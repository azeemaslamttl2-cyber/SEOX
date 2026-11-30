"""Local NLP service for SEOX: named-entity extraction with spaCy + BERT (Hugging Face token classification).

Listens on 127.0.0.1 only (no authentication: it is not reachable from outside the server). The Node app calls it
and falls back to its built-in extractor if this service is down, slow or errors, so nothing depends on it.

  GET  /health            -> {"ok": true, "spacy": true, "bert": true|false, ...}
  POST /entities {text, limit?, engine?}   engine: "hybrid" (default) | "spacy"
       -> {"engine": "hybrid"|"spacy", "entities": [{entity,type,mentions,salience,confidence}], "chars": n, "ms": n}

  POST /analyze {text, keyword?, options?, entities?}   unified SEO analysis (see analysis.py): n-grams, unique n-grams,
       skip-grams, word frequency, POS, lemmas, noun phrases, relations, questions, keyword density, intent and
       (entities: true) the hybrid entity list. Every answer carries the library versions and models used.

If NLP_SERVICE_TOKEN is set, POST requests must send it in the X-NLP-Token header.

Environment: NLP_SERVICE_TOKEN, NLP_HOST, NLP_PORT, NLP_BERT_MODEL, NLP_BERT_MAX_CHARS, NLP_THREADS, NLP_MAX_TEXT.
"""
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from merge import expand_to_word, merge_entities
import analysis

HOST = os.environ.get("NLP_HOST", "127.0.0.1")
PORT = int(os.environ.get("NLP_PORT", "8765"))
BERT_MODEL = os.environ.get("NLP_BERT_MODEL", "dslim/bert-base-NER")
BERT_MAX_CHARS = int(os.environ.get("NLP_BERT_MAX_CHARS", "6000"))  # BERT reads the start of long pages only (CPU cost)
SPACY_MAX_CHARS = int(os.environ.get("NLP_SPACY_MAX_CHARS", "60000"))
MAX_TEXT = int(os.environ.get("NLP_MAX_TEXT", "500000"))
THREADS = int(os.environ.get("NLP_THREADS", "3"))
CHUNK_CHARS = 1200  # ~300 tokens, safely under BERT's 512-token window

_spacy = None
_bert = None
_state = {"spacy": False, "bert": False, "bert_error": None}
TOKEN = os.environ.get("NLP_SERVICE_TOKEN", "")
_full = None  # spaCy pipeline with the lemmatizer, loaded on the first /analyze (the /entities path is untouched)
_full_lock = threading.Lock()
_infer_lock = threading.Lock()  # one inference at a time: keeps CPU use bounded on a shared host


def load_models():
    global _spacy, _bert
    import spacy
    _spacy = spacy.load("en_core_web_sm", disable=["lemmatizer"])
    _spacy.max_length = SPACY_MAX_CHARS + 1000
    _state["spacy"] = True
    try:
        import torch
        torch.set_num_threads(THREADS)
        from transformers import pipeline
        _bert = pipeline("token-classification", model=BERT_MODEL, aggregation_strategy="simple", device=-1)
        _state["bert"] = True
        print(f"[nlp] BERT model loaded: {BERT_MODEL}", flush=True)
    except Exception as error:  # the service still works with spaCy alone
        _state["bert_error"] = str(error)[:200]
        print(f"[nlp] BERT unavailable, spaCy only: {error}", flush=True)


def full_pipeline():
    global _full
    with _full_lock:
        if _full is None:
            import spacy
            _full = spacy.load("en_core_web_sm")
            _full.max_length = SPACY_MAX_CHARS + 1000
        return _full


def run_analysis(payload):
    text = re.sub(r"[ \t\r\f\v]+", " ", payload["text"]).strip()[:SPACY_MAX_CHARS]
    options = payload.get("options") if isinstance(payload.get("options"), dict) else {}
    keyword = payload.get("keyword") if isinstance(payload.get("keyword"), str) else None
    started = time.time()
    with _infer_lock:
        result = analysis.analyze_text(text, nlp=full_pipeline(), keyword=keyword, options=options)
    if payload.get("entities"):
        asked = payload.get("bertMaxChars")  # a caller may let BERT read further than the default, within a hard cap
        bert_max = min(asked, 30000) if isinstance(asked, int) and asked > 0 else BERT_MAX_CHARS
        ents = extract(text, 60, "hybrid", bert_max)
        result["entities"] = ents["entities"]
        result["entityEngine"] = ents["engine"]
        result["bertChars"] = ents["bertChars"]
    if keyword:
        result["intent"] = analysis.classify_intent_heuristic(keyword)
    result["libraries"]["transformers_model"] = BERT_MODEL if _state["bert"] else None
    result["libraries"]["spacy_model"] = "en_core_web_sm"
    result["ms"] = int((time.time() - started) * 1000)
    return result


def chunks(text, size=CHUNK_CHARS):
    """Split on whitespace near `size`, yielding (offset, piece)."""
    position = 0
    while position < len(text):
        end = min(len(text), position + size)
        if end < len(text):
            cut = max(text.rfind(". ", position, end), text.rfind("\n", position, end), text.rfind(" ", position, end))
            if cut > position + size // 2:
                end = cut + 1
        yield position, text[position:end]
        position = end


def run_bert(text, max_chars=BERT_MAX_CHARS):
    found = []
    for offset, piece in chunks(text[:max_chars]):
        for item in _bert(piece):
            start, end = expand_to_word(piece, int(item["start"]), int(item["end"]))
            found.append({
                "text": piece[start:end],  # slice the original text: never the sub-word fragments the tokenizer returns
                "label": item["entity_group"],
                "score": float(item["score"]),
                "start": offset + start,
                "end": offset + end,
            })
    return found


def extract(text, limit, engine, bert_max=BERT_MAX_CHARS):
    text = re.sub(r"[ \t\r\f\v]+", " ", text).strip()
    started = time.time()
    use_bert = engine != "spacy" and _state["bert"]
    with _infer_lock:
        doc = _spacy(text[:SPACY_MAX_CHARS])
        spacy_ents = [{"text": e.text, "label": e.label_, "start": e.start_char, "end": e.end_char} for e in doc.ents]
        bert_ents = run_bert(text, bert_max) if use_bert else []
    covered = min(len(text), bert_max) if use_bert else None
    entities = merge_entities(bert_ents, spacy_ents, limit=limit, bert_available=use_bert, bert_covered=covered)
    return {
        "engine": "hybrid" if use_bert else "spacy",
        "entities": entities,
        "chars": len(text),
        "bertChars": covered or 0,
        "ms": int((time.time() - started) * 1000),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "seox-nlp/1.0"

    def log_message(self, fmt, *args):  # keep the journal quiet
        pass

    def _send(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": _state["spacy"], **_state, "model": BERT_MODEL})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/entities", "/analyze"):
            return self._send(404, {"error": "not found"})
        if TOKEN and self.headers.get("X-NLP-Token", "") != TOKEN:
            return self._send(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > MAX_TEXT * 4:
                return self._send(413, {"error": "payload too large"})
            payload = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            return self._send(400, {"error": "invalid JSON"})
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            return self._send(400, {"error": "text is required"})
        if not _state["spacy"]:
            return self._send(503, {"error": "models are still loading"})
        if self.path == "/analyze":
            try:
                return self._send(200, run_analysis({**payload, "text": text[:MAX_TEXT]}))
            except Exception as error:
                print(f"[nlp] analyze failed: {type(error).__name__}: {error}", flush=True)
                return self._send(500, {"error": "analysis failed"})
        limit = payload.get("limit", 40)
        limit = limit if isinstance(limit, int) and 1 <= limit <= 200 else 40
        engine = "spacy" if payload.get("engine") == "spacy" else "hybrid"
        try:
            self._send(200, extract(text[:MAX_TEXT], limit, engine))
        except Exception as error:
            print(f"[nlp] extract failed: {type(error).__name__}", flush=True)
            self._send(500, {"error": "extraction failed"})


if __name__ == "__main__":
    load_models()
    print(f"[nlp] listening on {HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
