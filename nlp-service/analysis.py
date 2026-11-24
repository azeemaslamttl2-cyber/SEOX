"""Unified SEO text analysis: NLTK (n-grams, skip-grams, frequencies, stemming) + spaCy (POS, lemmas, noun phrases,
dependency relations, sentences). Pure functions, no network and no model downloads at call time:

  * NLTK is used only for data-free parts (ngrams/skipgrams/FreqDist/PorterStemmer). Stopwords come from the NLTK
    corpus when it is installed, otherwise from spaCy's built-in list, otherwise from a small built-in list.
  * spaCy is optional: pass `nlp=None` and the linguistic sections (pos, lemmas, noun phrases, relations) are empty.

Every phrase carries: phrase, n, count, percent (share of all n-grams of that order), context (sentence), position
(character offset of the first occurrence) and, for the target keyword, density.
"""
import re
from collections import Counter

try:  # NLTK is a hard requirement of the service, but keep imports failure-tolerant so tests can report clearly
    from nltk.util import ngrams as nltk_ngrams, skipgrams as nltk_skipgrams
    from nltk.probability import FreqDist
    from nltk.stem import PorterStemmer
    import nltk
    NLTK_VERSION = nltk.__version__
except Exception:  # pragma: no cover
    nltk_ngrams = nltk_skipgrams = FreqDist = PorterStemmer = None
    NLTK_VERSION = None

TOKEN_RE = re.compile(r"[a-z0-9]+(?:['’\-][a-z0-9]+)*")
SENTENCE_RE = re.compile(r"[^.!?\n]+[.!?]?", re.U)
QUESTION_START = re.compile(r"^(who|what|when|where|why|how|which|can|could|should|is|are|do|does|did|will|would|may)\b", re.I)

FALLBACK_STOPWORDS = frozenset(
    "a an the and or but if then so of in on at to for from by with as is are was were be been being it its this that these "
    "those i you he she we they me him her us them my your his our their not no do does did have has had will would can could "
    "should about into over under than too very just also more most other some such only own same".split()
)

DEFAULTS = {
    "ngram_sizes": [1, 2, 3],
    "top": 50,                 # phrases kept per section
    "min_count": 1,            # minimum frequency for a stored n-gram (uniques are always count == 1)
    "skip_distance": 2,        # max words skipped between the two words of a skip-gram
    "max_unique": 100,
    "context_chars": 240,
    "extra_stopwords": [],     # added to the stopword list
    "keep_words": [],          # removed from the stopword list (meaningful words such as "how", "not")
    "stopword_edges": False,   # True keeps n-grams that start/end with a stopword
}


def get_stopwords(extra=(), keep=()):
    words = None
    try:
        from nltk.corpus import stopwords
        words = set(stopwords.words("english"))
    except Exception:
        pass
    source = "nltk"
    if not words:
        try:
            from spacy.lang.en.stop_words import STOP_WORDS
            words, source = set(STOP_WORDS), "spacy"
        except Exception:
            words, source = set(FALLBACK_STOPWORDS), "builtin"
    words |= {w.lower() for w in extra}
    words -= {w.lower() for w in keep}
    return words, source


def split_sentences(text, doc=None):
    """[(start_char, sentence_text)]. spaCy sentence boundaries when a parsed doc is given, else a regex split."""
    if doc is not None:
        return [(s.start_char, s.text) for s in doc.sents if s.text.strip()]
    return [(m.start(), m.group().strip()) for m in SENTENCE_RE.finditer(text) if m.group().strip()]


def tokenize_sentence(sentence, offset=0):
    """[(token, absolute_char_start)] using a data-free regex tokenizer (lowercased)."""
    lowered = sentence.lower()
    return [(m.group(), offset + m.start()) for m in TOKEN_RE.finditer(lowered)]


def _pct(count, total):
    return round(count * 100.0 / total, 3) if total else 0.0


def _edge_ok(words, stop, allow_edges):
    return allow_edges or (words[0] not in stop and words[-1] not in stop)


def analyze_text(text, nlp=None, keyword=None, options=None):
    """Return the unified analysis dict for `text`. `keyword` (optional) adds keyword density."""
    opts = {**DEFAULTS, **(options or {})}
    if FreqDist is None:
        raise RuntimeError("nltk is not installed")
    sizes = sorted({int(n) for n in opts["ngram_sizes"] if 1 <= int(n) <= 6}) or [1, 2, 3]
    top = int(opts["top"])
    stop, stop_source = get_stopwords(opts["extra_stopwords"], opts["keep_words"])

    doc = nlp(text) if nlp is not None else None
    sentences = split_sentences(text, doc)
    sent_tokens = [(s, tokenize_sentence(s, off)) for off, s in sentences]
    all_tokens = [t for _, toks in sent_tokens for t, _ in toks]
    total_words = len(all_tokens)
    stemmer = PorterStemmer()

    # ---- word frequency (content words) ----
    content = [t for t in all_tokens if t not in stop and not t.isdigit() and len(t) > 1]
    word_freq = FreqDist(content)
    word_frequency = [
        {"term": w, "stem": stemmer.stem(w), "count": c, "percent": _pct(c, total_words)}
        for w, c in word_freq.most_common(top)
    ]

    # ---- n-grams (within sentences only, so phrases never straddle a sentence boundary) ----
    counts = {n: Counter() for n in sizes}
    first = {}   # (n, phrase) -> (position, sentence)
    for sentence, toks in sent_tokens:
        words = [t for t, _ in toks]
        for n in sizes:
            if len(words) < n:
                continue
            for i, gram in enumerate(nltk_ngrams(words, n)):
                if n > 1 and not _edge_ok(gram, stop, opts["stopword_edges"]):
                    continue
                if n == 1 and (gram[0] in stop or gram[0].isdigit() or len(gram[0]) < 2):
                    continue
                phrase = " ".join(gram)
                counts[n][phrase] += 1
                first.setdefault((n, phrase), (toks[i][1], sentence))

    ctx = int(opts["context_chars"])

    def rows(n, items):
        total = sum(counts[n].values())
        out = []
        for phrase, c in items:
            pos, sent = first[(n, phrase)]
            out.append({"phrase": phrase, "n": n, "count": c, "percent": _pct(c, total), "position": pos, "context": sent[:ctx]})
        return out

    names = {1: "unigrams", 2: "bigrams", 3: "trigrams"}
    ngram_out = {}
    for n in sizes:
        ranked = [(p, c) for p, c in counts[n].most_common() if c >= opts["min_count"]][:top]
        ngram_out[names.get(n, f"{n}grams")] = rows(n, ranked)

    # ---- unique n-grams: multi-word phrases that occur exactly once ----
    unique = []
    for n in sizes:
        if n < 2:
            continue
        singles = [(p, c) for p, c in counts[n].items() if c == 1]
        unique.extend(rows(n, singles))
    unique.sort(key=lambda r: (-r["n"], r["position"]))
    unique = unique[: int(opts["max_unique"])]

    # ---- skip-grams: pairs separated by 1..k skipped words (adjacent pairs are bigrams, excluded) ----
    k = int(opts["skip_distance"])
    skip_counts, skip_first = Counter(), {}
    for sentence, toks in sent_tokens:
        words = [t for t, _ in toks]
        if len(words) < 3:
            continue
        adj = Counter(zip(words, words[1:]))
        for pair, c in Counter(nltk_skipgrams(words, 2, k)).items():
            gap = c - adj.get(pair, 0)
            if gap <= 0 or pair[0] in stop or pair[1] in stop or pair[0] == pair[1] or len(pair[0]) < 2 or len(pair[1]) < 2:
                continue
            skip_counts[pair] += gap
            skip_first.setdefault(pair, sentence)
    skip_total = sum(skip_counts.values())
    skip_out = [
        {"phrase": f"{a} … {b}", "n": 2, "count": c, "percent": _pct(c, skip_total), "context": skip_first[(a, b)][:ctx]}
        for (a, b), c in skip_counts.most_common(top)
    ]

    # ---- repeated phrases (>=3 words, count >= 2) ----
    repeated = []
    for n in sizes:
        if n >= 3:
            repeated.extend(r for r in rows(n, counts[n].most_common()) if r["count"] >= 2)
    repeated = sorted(repeated, key=lambda r: -r["count"])[:top]

    # ---- keyword density ----
    keyword_stats = None
    if keyword and keyword.strip():
        k_tokens = TOKEN_RE.findall(keyword.lower())
        if k_tokens:
            n = len(k_tokens)
            occurrences = sum(
                1 for _, toks in sent_tokens
                for i in range(len(toks) - n + 1)
                if [t for t, _ in toks[i:i + n]] == k_tokens
            )
            keyword_stats = {
                "keyword": " ".join(k_tokens), "occurrences": occurrences,
                "density": _pct(occurrences * n, total_words),
                "inTitleZone": bool(sent_tokens) and " ".join(k_tokens) in " ".join(t for t, _ in sent_tokens[0][1]),
            }

    # ---- questions ----
    questions = []
    for _, s in sentences:
        s = s.strip()
        if s.endswith("?"):
            questions.append(s[:300])
    questions = list(dict.fromkeys(questions))[:top]

    # ---- spaCy linguistic section ----
    pos_counts, lemma_counts, noun_phrases, relations = {}, Counter(), Counter(), Counter()
    lemma_pos = {}  # lemma -> Counter of the POS tags it was seen with (the most common one is reported)
    if doc is not None:
        pos_counts = dict(Counter(t.pos_ for t in doc if not t.is_space and not t.is_punct))
        for t in doc:
            if t.is_alpha and not t.is_stop and len(t.text) > 1 and t.pos_ in ("NOUN", "VERB", "ADJ", "PROPN"):
                lemma_counts[t.lemma_.lower()] += 1
                lemma_pos.setdefault(t.lemma_.lower(), Counter())[t.pos_] += 1
        for chunk in doc.noun_chunks:
            words = [w for w in chunk if not w.is_stop and not w.is_punct]
            if words:
                noun_phrases[" ".join(w.text.lower() for w in words)] += 1
        for t in doc:
            if t.dep_ in ("nsubj", "nsubjpass") and t.head.pos_ == "VERB":
                for obj in (c for c in t.head.children if c.dep_ in ("dobj", "pobj", "attr", "dative")):
                    relations[(t.lemma_.lower(), t.head.lemma_.lower(), obj.lemma_.lower())] += 1
    lemma_total = sum(lemma_counts.values())

    return {
        "stats": {
            "chars": len(text), "words": total_words, "sentences": len(sentences),
            "vocabulary": len(set(all_tokens)),
            "lexicalDiversity": round(len(set(all_tokens)) / total_words, 4) if total_words else 0,
            "avgSentenceWords": round(total_words / len(sentences), 2) if sentences else 0,
            "stopwordShare": _pct(total_words - len([t for t in all_tokens if t not in stop]), total_words),
        },
        "wordFrequency": word_frequency,
        "ngrams": ngram_out,
        "uniqueNgrams": unique,
        "skipGrams": skip_out,
        "repeatedPhrases": repeated,
        "keyword": keyword_stats,
        "questions": questions,
        "pos": pos_counts,
        "lemmas": [
            {"lemma": w, "count": c, "percent": _pct(c, lemma_total), "pos": lemma_pos[w].most_common(1)[0][0]}
            for w, c in lemma_counts.most_common(top)
        ],
        "nounPhrases": [{"phrase": p, "count": c} for p, c in noun_phrases.most_common(top)],
        "relations": [
            {"subject": s, "predicate": v, "object": o, "count": c} for (s, v, o), c in relations.most_common(top)
        ],
        "config": {
            "ngramSizes": sizes, "top": top, "minCount": opts["min_count"], "skipDistance": k,
            "stopwordSource": stop_source, "stopwordEdges": opts["stopword_edges"],
            "extraStopwords": list(opts["extra_stopwords"]), "keepWords": list(opts["keep_words"]),
        },
        "libraries": {"nltk": NLTK_VERSION, "spacy": getattr(__import__("spacy"), "__version__", None) if doc is not None else None},
    }


INTENT_CUES = {
    "transactional": r"\b(buy|order|price|pricing|cheap|discount|coupon|deal|hire|quote|book|purchase|for sale|near me|cost)\b",
    "commercial": r"\b(best|top|review|reviews|vs|versus|compare|comparison|alternative|alternatives|recommended)\b",
    "navigational": r"\b(login|log in|sign in|website|official|contact|address|phone)\b",
    "informational": r"\b(what|why|how|when|who|guide|tutorial|tips|examples?|meaning|definition|learn|ideas)\b",
}


def classify_intent_heuristic(keyword):
    """Cue-word intent guess. Labelled method='heuristic' everywhere it is stored: it is not a model prediction."""
    text = (keyword or "").lower()
    for label in ("transactional", "commercial", "navigational", "informational"):
        match = re.search(INTENT_CUES[label], text)
        if match:
            return {"label": label, "score": None, "method": "heuristic", "cue": match.group(0)}
    return {"label": "informational", "score": None, "method": "heuristic-default", "cue": None}
