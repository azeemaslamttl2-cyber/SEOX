"""Local NLP service for SEOX: named-entity extraction with spaCy + BERT (Hugging Face token classification).

Listens on 127.0.0.1 only (no authentication: it is not reachable from outside the server). The Node app calls it
and falls back to its built-in extractor if this service is down, slow or errors, so nothing depends on it.

  GET  /health            -> {"ok": true, "spacy": true, "bert": true|false, ...}
  POST /entities {text, limit?, engine?}   engine: "hybrid" (default) | "spacy"
       -> {"engine": "hybrid"|"spacy", "entities": [{entity,type,mentions,salience,confidence}], "chars": n, "ms": n}

Environment: NLP_HOST, NLP_PORT, NLP_BERT_MODEL, NLP_BERT_MAX_CHARS, NLP_THREADS, NLP_MAX_TEXT.
"""
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from merge import expand_to_word, merge_entities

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


def run_bert(text):
    found = []
    for offset, piece in chunks(text[:BERT_MAX_CHARS]):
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


def extract(text, limit, engine):
    text = re.sub(r"[ \t\r\f\v]+", " ", text).strip()
    started = time.time()
    use_bert = engine != "spacy" and _state["bert"]
    with _infer_lock:
        doc = _spacy(text[:SPACY_MAX_CHARS])
        spacy_ents = [{"text": e.text, "label": e.label_, "start": e.start_char, "end": e.end_char} for e in doc.ents]
        bert_ents = run_bert(text) if use_bert else []
    covered = min(len(text), BERT_MAX_CHARS) if use_bert else None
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
        if self.path != "/entities":
            return self._send(404, {"error": "not found"})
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
