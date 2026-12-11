"""Text overlap between pages with datasketch MinHash + LSH.

Pure functions, no state: signatures are stored by the caller and passed back, so the LSH index is rebuilt from them
on every analysis. `estimate` is MinHash's estimate of Jaccard similarity; `exact` is the real Jaccard of the shingle
sets, computed only for the pairs LSH proposes.
"""
import base64
import difflib
import hashlib
import unicodedata

import numpy as np
from datasketch import MinHash, MinHashLSH

DEFAULT_SHINGLE = 3
DEFAULT_PERM = 128
MIN_WORDS = 20                 # shorter pages are too small to compare meaningfully
MAX_PAIRS = 5000               # strongest pairs returned
MAX_CANDIDATES = 300_000       # guard against a site made of one repeated page
COMPARE_WORDS = 8000           # words per page used to find matching passages

_CJK = ((0x3040, 0x30FF), (0x3400, 0x9FFF), (0xAC00, 0xD7AF))


def words(text):
    """Words in their original spelling. Letters, marks and digits form words; CJK characters count one each."""
    out = []
    for char in unicodedata.normalize("NFKC", str(text or "")):
        if any(low <= ord(char) <= high for low, high in _CJK):
            out.append(f" {char} ")
        elif unicodedata.category(char)[0] in "LMN":
            out.append(char)
        else:
            out.append(" ")
    return "".join(out).split()


def tokens(text):
    return [w.casefold() for w in words(text)]


def shingles(toks, size):
    if not toks:
        return set()
    if len(toks) <= size:
        return {" ".join(toks)}
    return {" ".join(toks[i:i + size]) for i in range(len(toks) - size + 1)}


def make_minhash(shingle_set, num_perm):
    m = MinHash(num_perm=num_perm)
    if shingle_set:
        m.update_batch([s.encode("utf-8") for s in shingle_set])
    return m


def signature_key(toks, size, num_perm):
    """Changes whenever the stored signature would no longer be valid."""
    scheme = MinHash(num_perm=num_perm).scheme
    head = f"{size}|{num_perm}|{scheme}|"
    return hashlib.sha256((head + " ".join(toks)).encode("utf-8")).hexdigest()


def encode(minhash):
    return base64.b64encode(np.asarray(minhash.hashvalues, dtype="<u8").tobytes()).decode("ascii")


def decode(signature, num_perm):
    values = np.frombuffer(base64.b64decode(signature), dtype="<u8")
    if len(values) != num_perm:
        raise ValueError("signature length does not match num_perm")
    reference = MinHash(num_perm=num_perm)
    return MinHash(num_perm=num_perm, scheme=reference.scheme,
                   hashvalues=values.astype(reference.hashvalues.dtype))


def jaccard(a, b):
    if not a or not b:
        return 0.0
    shared = len(a & b)
    return shared / (len(a) + len(b) - shared)


def _clusters(pairs):
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for p in pairs:
        parent[find(p["a"])] = find(p["b"])
    groups = {}
    for p in pairs:
        group = groups.setdefault(find(p["a"]), {"scores": [], "weight": {}})
        group["scores"].append(p["exact"])
        for member in (p["a"], p["b"]):
            group["weight"][member] = group["weight"].get(member, 0) + p["exact"]
    out = []
    for group in groups.values():
        members = sorted(group["weight"], key=lambda m: (-group["weight"][m], str(m)))
        scores = group["scores"]
        out.append({
            "primary": members[0],
            "members": members,
            "average": sum(scores) / len(scores),
            "highest": max(scores),
            "lowest": min(scores),
        })
    return sorted(out, key=lambda c: (-len(c["members"]), -c["average"]))


def analyze(documents, shingle_size=DEFAULT_SHINGLE, num_perm=DEFAULT_PERM, threshold=0.5):
    """documents: [{id, text, signature?, signatureKey?}]. Returns signatures, similar pairs and clusters."""
    lsh = MinHashLSH(threshold=max(0.1, threshold - 0.15), num_perm=num_perm)
    sets, whole, minhashes, results = {}, {}, {}, []
    candidates = set()
    truncated = False
    for doc in documents:
        doc_id = doc["id"]
        toks = tokens(doc.get("text"))
        key = signature_key(toks, shingle_size, num_perm)
        entry = {"id": doc_id, "words": len(toks), "signatureKey": key, "tooShort": len(toks) < MIN_WORDS, "reused": False}
        if entry["tooShort"]:
            results.append(entry)
            continue
        sets[doc_id] = {hash(s) for s in shingles(toks, shingle_size)}
        whole[doc_id] = hash(" ".join(toks))
        minhash = None
        if doc.get("signature") and doc.get("signatureKey") == key:
            try:
                minhash = decode(doc["signature"], num_perm)
                entry["reused"] = True
            except ValueError:
                minhash = None
        if minhash is None:
            minhash = make_minhash(shingles(toks, shingle_size), num_perm)
            entry["signature"] = encode(minhash)
        # Query before inserting: each pair is proposed once.
        if len(candidates) < MAX_CANDIDATES:
            candidates.update((other, doc_id) for other in lsh.query(minhash))
        else:
            truncated = True
        lsh.insert(doc_id, minhash)
        minhashes[doc_id] = minhash
        results.append(entry)

    pairs = []
    for a, b in candidates:
        identical = whole[a] == whole[b]
        exact = 1.0 if identical else jaccard(sets[a], sets[b])
        if exact >= threshold:
            pairs.append({"a": a, "b": b, "exact": exact, "estimate": float(minhashes[a].jaccard(minhashes[b])),
                          "identical": identical})
    pairs.sort(key=lambda p: (-p["exact"], str(p["a"]), str(p["b"])))
    return {
        "documents": results,
        "pairs": pairs[:MAX_PAIRS],
        "totalPairs": len(pairs),
        "clusters": _clusters(pairs),
        "truncated": truncated or len(pairs) > MAX_PAIRS,
    }


def compare(text_a, text_b, shingle_size=DEFAULT_SHINGLE, num_perm=DEFAULT_PERM):
    """One pair in detail, with the longest passages both pages share."""
    a, b = words(text_a), words(text_b)
    la, lb = [w.casefold() for w in a], [w.casefold() for w in b]
    sa, sb = shingles(la, shingle_size), shingles(lb, shingle_size)
    matcher = difflib.SequenceMatcher(None, la[:COMPARE_WORDS], lb[:COMPARE_WORDS], autojunk=False)
    blocks = [m for m in matcher.get_matching_blocks() if m.size >= 8]
    blocks.sort(key=lambda m: -m.size)
    return {
        "exact": jaccard(sa, sb),
        "estimate": float(make_minhash(sa, num_perm).jaccard(make_minhash(sb, num_perm))) if sa and sb else 0.0,
        "passages": [{"words": m.size, "text": " ".join(a[m.a:m.a + m.size])[:600]} for m in blocks[:8]],
        "sharedWords": sum(m.size for m in blocks),
    }
