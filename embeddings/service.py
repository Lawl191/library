#!/usr/bin/env python3
"""Private CPU embedding service. No stub or random-vector production mode exists."""
from collections import deque
from dataclasses import dataclass
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
import re
import socket
import sys
import threading
import time

DEFAULT_MODEL = "BAAI/bge-small-zh-v1.5"
DEFAULT_REVISION = "7999e1d3359715c523056ef9478215996d62a620"


def validate_model_reference(model, revision):
    if not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*", model):
        raise ValueError("EMBEDDING_MODEL must be a Hugging Face organization/model identifier")
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("EMBEDDING_REVISION must pin a 40-character model commit")


def integer_env(env, key, default, minimum, maximum):
    try:
        value = int(env.get(key, str(default)))
    except (ValueError, TypeError):
        raise ValueError(f"{key} must be an integer") from None
    if not minimum <= value <= maximum:
        raise ValueError(f"{key} outside permitted range")
    return value


@dataclass(frozen=True)
class Config:
    api_key: str
    model: str = DEFAULT_MODEL
    revision: str = DEFAULT_REVISION
    dimensions: int = 512
    pooling: str = "cls"
    host: str = "0.0.0.0"
    port: int = 8080
    cache_dir: str = "/models"
    local_files_only: bool = False
    max_body_bytes: int = 65536
    max_inputs: int = 16
    max_text_chars: int = 4096
    max_input_tokens: int = 512
    max_total_tokens: int = 4096
    concurrency: int = 1
    requests_per_minute: int = 60
    http_connections: int = 8
    threads: int = 2

    def __post_init__(self):
        if not isinstance(self.api_key, str) or not 32 <= len(self.api_key) <= 256 or not re.fullmatch(r"[A-Za-z0-9._~-]+", self.api_key):
            raise ValueError("EMBEDDING_API_KEY must be a nonempty random token of 32–256 ASCII characters")
        validate_model_reference(self.model, self.revision)
        if self.pooling not in ("cls", "mean"):
            raise ValueError("EMBEDDING_POOLING must be cls or mean")

    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        return cls(
            api_key=env.get("EMBEDDING_API_KEY", ""),
            model=env.get("EMBEDDING_MODEL", DEFAULT_MODEL),
            revision=env.get("EMBEDDING_REVISION", DEFAULT_REVISION),
            dimensions=integer_env(env, "EMBEDDING_DIMENSIONS", 512, 1, 8192),
            pooling=env.get("EMBEDDING_POOLING", "cls"),
            host=env.get("EMBEDDING_HOST", "0.0.0.0"),
            port=integer_env(env, "EMBEDDING_PORT", 8080, 1, 65535),
            cache_dir=env.get("EMBEDDING_CACHE_DIR", "/models"),
            local_files_only=env.get("HF_HUB_OFFLINE", "0") == "1",
            max_body_bytes=integer_env(env, "EMBEDDING_MAX_BODY_BYTES", 65536, 1024, 262144),
            max_inputs=integer_env(env, "EMBEDDING_MAX_INPUTS", 16, 1, 32),
            max_text_chars=integer_env(env, "EMBEDDING_MAX_TEXT_CHARS", 4096, 64, 16384),
            max_input_tokens=integer_env(env, "EMBEDDING_MAX_INPUT_TOKENS", 512, 16, 8192),
            max_total_tokens=integer_env(env, "EMBEDDING_MAX_TOTAL_TOKENS", 4096, 16, 16384),
            concurrency=integer_env(env, "EMBEDDING_CONCURRENCY", 1, 1, 4),
            requests_per_minute=integer_env(env, "EMBEDDING_REQUESTS_PER_MINUTE", 60, 1, 600),
            http_connections=integer_env(env, "EMBEDDING_HTTP_CONNECTIONS", 8, 2, 32),
            threads=integer_env(env, "EMBEDDING_THREADS", 2, 1, 8),
        )


class RequestError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class TransformersEngine:
    """Real AutoModel inference with the pooling specified by the model card."""
    def __init__(self, config):
        import torch
        from transformers import AutoModel, AutoTokenizer
        self.config = config
        self.torch = torch
        torch.set_num_threads(config.threads)
        torch.set_num_interop_threads(1)
        kwargs = dict(revision=config.revision, cache_dir=config.cache_dir,
                      local_files_only=config.local_files_only, trust_remote_code=False)
        self.tokenizer = AutoTokenizer.from_pretrained(config.model, **kwargs)
        self.model = AutoModel.from_pretrained(config.model, use_safetensors=True, **kwargs).to("cpu")
        self.model.eval()
        self.dimensions = int(self.model.config.hidden_size)
        self.max_tokens = min(int(self.model.config.max_position_embeddings), int(self.tokenizer.model_max_length))
        if self.dimensions != config.dimensions or config.max_input_tokens > self.max_tokens:
            raise ValueError("model dimensions or token limit disagree with configuration")

    def token_lengths(self, texts):
        # Never silently truncate: every indexed token must belong to the recorded chunk.
        encoded = self.tokenizer(texts, add_special_tokens=True, truncation=False, padding=False)
        return [len(tokens) for tokens in encoded["input_ids"]]

    def encode(self, texts):
        encoded = self.tokenizer(texts, add_special_tokens=True, truncation=False, padding=True, return_tensors="pt")
        with self.torch.inference_mode():
            hidden = self.model(**encoded).last_hidden_state
            if self.config.pooling == "cls":
                vectors = hidden[:, 0]
            else:
                mask = encoded["attention_mask"].unsqueeze(-1).expand(hidden.size()).float()
                vectors = (hidden * mask).sum(1) / mask.sum(1).clamp(min=1e-9)
            vectors = self.torch.nn.functional.normalize(vectors, p=2, dim=1)
        return vectors.cpu().tolist()


class Runtime:
    def __init__(self, config, engine_factory=TransformersEngine, clock=time.monotonic):
        self.config, self.engine_factory, self.clock = config, engine_factory, clock
        self.engine = None
        self.state = "loading"
        self.lock = threading.Lock()
        self.inference_slots = threading.BoundedSemaphore(config.concurrency)
        self.requests = deque()

    def load(self):
        try:
            engine = self.engine_factory(self.config)
            if engine.dimensions != self.config.dimensions:
                raise ValueError("model dimension mismatch")
            # Readiness requires a real forward pass, not just an import or download.
            self.validate_vectors(engine.encode(["初始化向量服务"]), 1)
            with self.lock:
                self.engine = engine
                self.state = "ready"
            print("embedding model ready", flush=True)
        except Exception as error:
            with self.lock:
                self.state = "model_load_failed"
            # Exception messages can contain paths, credentials or request content.
            print(f"embedding model unavailable ({type(error).__name__}); check pinned model, dependencies, cache and network", file=sys.stderr, flush=True)

    def start(self):
        thread = threading.Thread(target=self.load, name="model-loader", daemon=True)
        thread.start()
        return thread

    def status(self):
        with self.lock:
            return {"ok": self.state == "ready", "state": self.state}

    def validate_vectors(self, vectors, expected):
        if not isinstance(vectors, list) or len(vectors) != expected:
            raise ValueError("invalid embedding count")
        for vector in vectors:
            if not isinstance(vector, list) or len(vector) != self.config.dimensions:
                raise ValueError("invalid embedding dimensions")
            if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in vector):
                raise ValueError("non-finite embedding")
            norm = math.sqrt(sum(value * value for value in vector))
            if not 0.99 <= norm <= 1.01:
                raise ValueError("embedding must have unit norm")

    def embed(self, payload):
        if not isinstance(payload, dict) or set(payload) - {"model", "input", "encoding_format", "dimensions", "user"}:
            raise RequestError(400, "invalid_request", "Unsupported embedding request fields.")
        if payload.get("model") != self.config.model:
            raise RequestError(400, "model_mismatch", "Requested model does not match the configured model.")
        if payload.get("encoding_format", "float") != "float":
            raise RequestError(400, "unsupported_encoding", "Only float embeddings are supported.")
        if "dimensions" in payload and (type(payload["dimensions"]) is not int or payload["dimensions"] != self.config.dimensions):
            raise RequestError(400, "dimension_mismatch", "Requested dimensions do not match the model.")
        if "user" in payload and (not isinstance(payload["user"], str) or len(payload["user"]) > 128):
            raise RequestError(400, "invalid_user", "Optional user must be a short string.")
        texts = payload.get("input")
        if isinstance(texts, str):
            texts = [texts]
        if not isinstance(texts, list) or not 1 <= len(texts) <= self.config.max_inputs:
            raise RequestError(400, "input_limit", "Input must contain a bounded nonempty list of strings.")
        if any(not isinstance(value, str) or not value.strip() or len(value) > self.config.max_text_chars for value in texts):
            raise RequestError(400, "invalid_input", "Each input must be a nonempty string within the character limit.")
        with self.lock:
            if self.state != "ready":
                raise RequestError(503, "model_not_ready", "Embedding model is not ready.")
            now = self.clock()
            while self.requests and self.requests[0] <= now - 60:
                self.requests.popleft()
            if len(self.requests) >= self.config.requests_per_minute:
                raise RequestError(429, "rate_limit", "Embedding request rate exceeded.")
            self.requests.append(now)
        if not self.inference_slots.acquire(blocking=False):
            raise RequestError(429, "busy", "Embedding inference is busy; retry later.")
        try:
            lengths = self.engine.token_lengths(texts)
            if len(lengths) != len(texts) or any(type(size) is not int or size < 1 for size in lengths):
                raise ValueError("invalid tokenizer result")
            if max(lengths) > self.config.max_input_tokens or sum(lengths) > self.config.max_total_tokens:
                raise RequestError(400, "token_limit", "Embedding input exceeds the per-text or batch token limit; split it first.")
            vectors = self.engine.encode(texts)
            self.validate_vectors(vectors, len(texts))
            return {"object": "list", "model": self.config.model,
                    "data": [{"object": "embedding", "index": index, "embedding": vector} for index, vector in enumerate(vectors)],
                    "usage": {"prompt_tokens": sum(lengths), "total_tokens": sum(lengths)}}
        except RequestError:
            raise
        except Exception as error:
            print(f"embedding inference failed ({type(error).__name__})", file=sys.stderr, flush=True)
            raise RequestError(503, "inference_failed", "Embedding inference failed.") from None
        finally:
            self.inference_slots.release()


class BoundedHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 16
    allow_reuse_address = True

    def __init__(self, address, runtime):
        self.runtime = runtime
        self.connection_slots = threading.BoundedSemaphore(runtime.config.http_connections)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.connection_slots.acquire(blocking=False):
            try:
                request.settimeout(1)
                request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            except OSError:
                pass
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.connection_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connection_slots.release()

    def handle_error(self, request, client_address):
        print("embedding HTTP connection failed", file=sys.stderr, flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "PrivateEmbedding/1"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, format, *args):
        # No request bodies, query strings, IP addresses, or bearer values in logs.
        return

    def respond(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        if status == 429:
            self.send_header("Retry-After", "2")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def error(self, status, code, message):
        self.respond(status, {"error": {"message": message, "type": code, "code": code}})

    def do_GET(self):
        if self.path == "/healthz":
            self.respond(200, {"ok": True})
        elif self.path == "/readyz":
            status = self.server.runtime.status()
            self.respond(200 if status["ok"] else 503, status)
        else:
            self.error(404, "not_found", "Endpoint not found.")

    def do_POST(self):
        if self.path != "/v1/embeddings":
            self.error(404, "not_found", "Endpoint not found.")
            return
        runtime = self.server.runtime
        auth = self.headers.get_all("Authorization", [])
        expected = ("Bearer " + runtime.config.api_key).encode("ascii")
        if len(auth) != 1 or not hmac.compare_digest(auth[0].encode("utf-8"), expected):
            self.error(401, "unauthorized", "A valid embedding bearer token is required.")
            return
        try:
            if self.headers.get_all("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                raise RequestError(400, "invalid_length", "A single Content-Length is required; chunked encoding is not accepted.")
            raw_length = self.headers.get("Content-Length", "")
            if not re.fullmatch(r"[0-9]{1,10}", raw_length):
                raise RequestError(400, "invalid_length", "Invalid Content-Length.")
            length = int(raw_length)
            if length > runtime.config.max_body_bytes:
                raise RequestError(413, "body_too_large", "Embedding request body exceeds the limit.")
            if self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json":
                raise RequestError(415, "invalid_content_type", "Content-Type must be application/json.")
            body = self.rfile.read(length)
            if len(body) != length:
                raise RequestError(400, "incomplete_body", "Incomplete request body.")
            try:
                payload = json.loads(body)
            except (ValueError, UnicodeError, RecursionError):
                raise RequestError(400, "invalid_json", "Invalid JSON request.") from None
            self.respond(200, runtime.embed(payload))
        except RequestError as error:
            self.error(error.status, error.code, error.message)
        except (TimeoutError, socket.timeout):
            self.error(408, "request_timeout", "Request body timed out.")


def main():
    try:
        config = Config.from_env()
    except ValueError as error:
        raise SystemExit(str(error)) from None
    runtime = Runtime(config)
    server = BoundedHTTPServer((config.host, config.port), runtime)
    runtime.start()
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
