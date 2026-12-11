"""Local MinHash service for SEOX. Listens on 127.0.0.1 only; the Node app and worker are its only callers.

  GET  /health   -> {"ok": true, "datasketch": "x.y.z"}
  POST /analyze  {documents:[{id,text,signature?,signatureKey?}], shingleSize?, numPerm?, threshold?}
  POST /compare  {a, b, shingleSize?, numPerm?}

If MINHASH_TOKEN is set, POST requests must send it in the X-MinHash-Token header.
Environment: MINHASH_HOST, MINHASH_PORT, MINHASH_TOKEN, MINHASH_MAX_BODY.
"""
import hmac
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import datasketch

import engine

HOST = os.environ.get("MINHASH_HOST", "127.0.0.1")
PORT = int(os.environ.get("MINHASH_PORT", "8766"))
TOKEN = os.environ.get("MINHASH_TOKEN", "")
MAX_BODY = int(os.environ.get("MINHASH_MAX_BODY", str(100 * 1024 * 1024)))
_work = threading.Lock()  # one analysis at a time keeps memory and CPU bounded


def _int(value, default, low, high):
    return value if isinstance(value, int) and low <= value <= high else default


def handle(path, payload):
    size = _int(payload.get("shingleSize"), engine.DEFAULT_SHINGLE, 1, 10)
    perm = _int(payload.get("numPerm"), engine.DEFAULT_PERM, 64, 512)
    if path == "/analyze":
        documents = payload.get("documents")
        if not isinstance(documents, list) or len(documents) > 5000 or not all(
                isinstance(d, dict) and "id" in d for d in documents):
            raise ValueError("documents must be a list of at most 5000 items with an id")
        threshold = payload.get("threshold")
        threshold = threshold if isinstance(threshold, (int, float)) and 0.1 <= threshold <= 1 else 0.5
        with _work:
            return engine.analyze(documents, size, perm, float(threshold))
    if not isinstance(payload.get("a"), str) or not isinstance(payload.get("b"), str):
        raise ValueError("a and b must be text")
    with _work:
        return engine.compare(payload["a"], payload["b"], size, perm)


class Handler(BaseHTTPRequestHandler):
    server_version = "seox-minhash/1.0"

    def log_message(self, fmt, *args):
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
            return self._send(200, {"ok": True, "datasketch": datasketch.__version__})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/analyze", "/compare"):
            return self._send(404, {"error": "not found"})
        if TOKEN and not hmac.compare_digest(self.headers.get("X-MinHash-Token", "").encode(), TOKEN.encode()):
            return self._send(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > MAX_BODY:
                return self._send(413, {"error": "payload too large"})
            payload = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError
        except Exception:
            return self._send(400, {"error": "invalid JSON"})
        try:
            self._send(200, handle(self.path, payload))
        except ValueError as error:
            self._send(400, {"error": str(error)})
        except Exception as error:
            print(f"[minhash] {self.path} failed: {type(error).__name__}: {error}", flush=True)
            self._send(500, {"error": "analysis failed"})


if __name__ == "__main__":
    print(f"[minhash] datasketch {datasketch.__version__}, listening on {HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
