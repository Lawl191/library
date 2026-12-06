"""Protocol/resource-boundary tests with an injected fake engine, NOT model quality tests."""
import contextlib
import http.client
import io
import json
import threading
import unittest
from dataclasses import replace
from service import BoundedHTTPServer, Config, Runtime

KEY = "test-only-" + "a" * 40


class FakeEngine:
    """Explicit deterministic test fixture; never selected by production configuration."""
    dimensions = 4

    def __init__(self, config):
        self.inputs = []

    def token_lengths(self, texts):
        return [len(text) + 2 for text in texts]

    def encode(self, texts):
        self.inputs.extend(texts)
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]


class EmbeddingProtocolTest(unittest.TestCase):
    def setUp(self):
        self.config = Config(api_key=KEY, dimensions=4, max_text_chars=64, max_input_tokens=32, max_total_tokens=40, max_inputs=3, max_body_bytes=1024)
        self.runtime = Runtime(self.config, engine_factory=FakeEngine)
        with contextlib.redirect_stdout(io.StringIO()):
            self.runtime.load()
        self.server = BoundedHTTPServer(("127.0.0.1", 0), self.runtime)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, payload=None, path="/v1/embeddings", auth=KEY, method="POST", headers=None):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        request_headers = {"Content-Type": "application/json"}
        if auth is not None:
            request_headers["Authorization"] = "Bearer " + auth
        request_headers.update(headers or {})
        body = json.dumps(payload).encode() if payload is not None else b""
        connection.request(method, path, body, request_headers)
        response = connection.getresponse()
        result = response.status, json.loads(response.read())
        connection.close()
        return result

    def payload(self, **changes):
        return {"model": self.config.model, "input": ["路径", "文件"], **changes}

    def test_auth_and_openai_shape(self):
        for auth in (None, "wrong"):
            status, result = self.request(self.payload(), auth=auth)
            self.assertEqual(status, 401)
            self.assertNotIn(KEY, json.dumps(result))
        status, result = self.request(self.payload(dimensions=4, encoding_format="float"))
        self.assertEqual(status, 200)
        self.assertEqual(result["model"], self.config.model)
        self.assertEqual(result["data"][0], {"object": "embedding", "index": 0, "embedding": [1.0, 0.0, 0.0, 0.0]})
        self.assertEqual([item["index"] for item in result["data"]], [0, 1])
        self.assertEqual(result["usage"]["total_tokens"], 8)
        self.assertEqual(self.request(self.payload(input="单个文本"))[0], 200)

    def test_fail_closed_input_model_dimensions_encoding_and_budgets(self):
        invalid = [
            {"input": []}, {"input": [1, 2]}, {"input": ""}, {"input": " "},
            {"input": ["a"] * 4}, {"input": "a" * 65}, {"input": "a" * 31},
            {"input": ["a" * 20, "b" * 20]},
            {"model": "another/model"}, {"dimensions": 3}, {"dimensions": "4"},
            {"dimensions": True}, {"encoding_format": "base64"}, {"command": "shell"},
        ]
        for changes in invalid:
            with self.subTest(changes=changes):
                self.assertEqual(self.request(self.payload(**changes))[0], 400)
        self.assertEqual(self.request(self.payload(input="x" * 2000))[0], 413)
        self.assertEqual(self.request(self.payload(), headers={"Content-Type": "text/plain"})[0], 415)

    def test_health_readiness_and_model_load_failure_are_distinct(self):
        self.assertEqual(self.request(path="/healthz", method="GET")[0], 200)
        self.assertEqual(self.request(path="/readyz", method="GET")[0], 200)
        self.runtime.state = "loading"
        self.assertEqual(self.request(path="/readyz", method="GET")[0], 503)
        self.assertEqual(self.request(self.payload())[1]["error"]["code"], "model_not_ready")
        def unavailable(config):
            raise ModuleNotFoundError("secret path MUST NOT enter response/logs")
        failing = Runtime(self.config, unavailable)
        log = io.StringIO()
        with contextlib.redirect_stderr(log):
            failing.load()
        self.assertEqual(failing.status(), {"ok": False, "state": "model_load_failed"})
        self.assertNotIn("secret path", log.getvalue())

    def test_readiness_requires_correct_dimension_and_real_forward_pass(self):
        class BadDimension(FakeEngine):
            dimensions = 3
        class BrokenForward(FakeEngine):
            def encode(self, texts):
                raise RuntimeError("failed warmup")
        for engine in (BadDimension, BrokenForward):
            runtime = Runtime(self.config, engine)
            with contextlib.redirect_stderr(io.StringIO()):
                runtime.load()
            self.assertFalse(runtime.status()["ok"])

    def test_nonfinite_zero_or_wrong_dimension_vectors_never_escape(self):
        for invalid in ([float("nan"), 0, 0, 0], [0, 0, 0, 0], [1, 0, 0], [True, 0, 0, 0]):
            self.runtime.engine.encode = lambda texts: [invalid for _ in texts]
            with contextlib.redirect_stderr(io.StringIO()):
                status, result = self.request(self.payload())
            self.assertEqual(status, 503)
            self.assertEqual(result["error"]["code"], "inference_failed")
            self.assertNotIn("data", result)

    def test_rate_limit_expires_and_does_not_allow_unbounded_request_queue(self):
        current = [100.0]
        self.runtime.config = replace(self.config, requests_per_minute=1)
        self.runtime.clock = lambda: current[0]
        self.assertEqual(self.request(self.payload())[0], 200)
        self.assertEqual(self.request(self.payload())[1]["error"]["code"], "rate_limit")
        current[0] += 60
        self.assertEqual(self.request(self.payload())[0], 200)

    def test_busy_inference_rejects_second_request_without_queueing(self):
        entered, release = threading.Event(), threading.Event()
        original = self.runtime.engine.encode
        def blocked(texts):
            entered.set()
            release.wait(2)
            return original(texts)
        self.runtime.engine.encode = blocked
        results = []
        request = threading.Thread(target=lambda: results.append(self.request(self.payload())))
        request.start()
        self.assertTrue(entered.wait(1))
        try:
            status, result = self.request(self.payload())
            self.assertEqual(status, 429)
            self.assertEqual(result["error"]["code"], "busy")
        finally:
            release.set()
            request.join(2)
        self.assertEqual(results[0][0], 200)

    def test_duplicate_auth_and_transfer_encoding_fail(self):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        connection.putrequest("POST", "/v1/embeddings")
        connection.putheader("Authorization", "Bearer " + KEY)
        connection.putheader("Authorization", "Bearer " + KEY)
        connection.putheader("Content-Length", "0")
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 401)
        connection.close()
        self.assertEqual(self.request(self.payload(), headers={"Transfer-Encoding": "chunked"})[0], 400)


class ConfigurationTest(unittest.TestCase):
    def test_no_default_key_floating_revision_or_unbounded_resources(self):
        for env in ({}, {"EMBEDDING_API_KEY": "short"}, {"EMBEDDING_API_KEY": "x\n" * 40}):
            with self.assertRaises(ValueError):
                Config.from_env(env)
        for value in ({"EMBEDDING_REVISION": "main"}, {"EMBEDDING_MODEL": "../../etc/passwd"}, {"EMBEDDING_CONCURRENCY": "100"}, {"EMBEDDING_DIMENSIONS": "nan"}):
            with self.assertRaises(ValueError):
                Config.from_env({"EMBEDDING_API_KEY": KEY, **value})


if __name__ == "__main__":
    unittest.main()
