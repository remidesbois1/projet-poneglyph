"""Behaviour of the local HTTP server, with torch and transformers replaced by fakes."""

import base64
import io
import json
import os
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import local_ocr_server as server  # noqa: E402
from fake_runtime import FakeModel, fake_runtime  # noqa: E402

PROMPTS = {
    entry["key"]: entry["content"].strip()
    for entry in json.loads(
        (ROOT.parent / "packages" / "shared" / "src" / "llm-prompts.json").read_text(encoding="utf-8")
    )
}
PAGE_MODELS = (server.BBOX_MODEL_KEY, server.SURYA_BBOX_MODEL_KEY)


def png_base64():
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode("ascii")


class LocalServerTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(mock.patch.dict(os.environ, {server.LOCAL_TOKEN_ENV: ""}))
        self.enterContext(fake_runtime(server))
        self.client = TestClient(server.app, base_url="http://127.0.0.1:8765")

    def run_ocr(self, model_key, **body):
        endpoint = "/ocr" if model_key in PAGE_MODELS else "/ocr/text"
        return self.client.post(
            endpoint,
            params={"model_key": model_key},
            json={"image_bytes_base64": png_base64(), **body},
        )

    def status(self, model_key):
        return self.client.get("/model/status", params={"model_key": model_key}).json()


class PromptTests(LocalServerTests):
    def test_each_model_defaults_to_the_prompt_it_was_trained_with(self):
        expected = {
            server.BBOX_MODEL_KEY: None,
            server.TEXT_MODEL_KEY: PROMPTS["ocr_lighton_bubble"],
            server.SURYA_MODEL_KEY: PROMPTS["ocr_surya_bubble"],
            server.SURYA_BBOX_MODEL_KEY: PROMPTS["ocr_page_bbox_training_lines"],
        }
        self.assertEqual(set(expected), set(server.MODEL_CONFIGS))
        for model_key, prompt in expected.items():
            for body in ({}, {"prompt": None}, {"prompt": ""}):
                with self.subTest(model=model_key, body=body):
                    self.assertEqual(self.run_ocr(model_key, **body).status_code, 200)
                    sent = server.get_model_state(model_key)["processor"].prompts[-1]
                    self.assertEqual(sent, prompt)

    def test_the_line_format_of_the_trained_page_models_is_parsed(self):
        FakeModel.output_text = "Attends-moi ! [10,20,300,180]\nJ'arrive [400,20,700,180]"
        response = self.run_ocr(server.SURYA_BBOX_MODEL_KEY).json()
        self.assertEqual(
            response["bubbles"],
            [
                {"content": "Attends-moi !", "bbox": [10, 20, 300, 180]},
                {"content": "J'arrive", "bbox": [400, 20, 700, 180]},
            ],
        )


class InferenceErrorTests(LocalServerTests):
    def test_a_failed_inference_keeps_the_model_ready(self):
        for model_key in server.MODEL_CONFIGS:
            for error, message in (
                (RuntimeError("bad crop"), "bad crop"),
                (RuntimeError("CUDA out of memory. Tried to allocate"), "Mémoire GPU insuffisante"),
                (KeyError("token"), "token"),
            ):
                with self.subTest(model=model_key, error=error):
                    FakeModel.generation_error = error
                    failed = self.run_ocr(model_key)
                    self.assertEqual(failed.status_code, 500)
                    self.assertIn(message, failed.json()["error"])
                    status = self.status(model_key)
                    self.assertTrue(status["ready"])
                    self.assertIsNone(status["error"])
                    self.assertIn(message, status["last_inference_error"])

                    FakeModel.generation_error = None
                    self.assertEqual(self.run_ocr(model_key).status_code, 200)
                    self.assertIsNone(self.status(model_key)["last_inference_error"])

    def test_a_failed_load_is_reported_and_can_be_retried(self):
        load = {"model_key": server.TEXT_MODEL_KEY}
        with mock.patch.object(server, "load_processor", side_effect=RuntimeError("weights unreadable")):
            response = self.client.post("/model/load", params=load)
            self.assertEqual(response.status_code, 500)
            self.assertEqual(response.json()["error"], "weights unreadable")
            self.assertEqual(self.run_ocr(server.TEXT_MODEL_KEY).json()["error"], "weights unreadable")
        self.assertFalse(self.status(server.TEXT_MODEL_KEY)["ready"])

        status = self.client.post("/model/load", params=load).json()
        self.assertTrue(status["ready"])
        self.assertIsNone(status["error"])

    def test_a_failed_download_does_not_disable_a_loaded_model(self):
        self.client.post("/model/load", params={"model_key": server.TEXT_MODEL_KEY})
        with mock.patch.object(server, "download_model", side_effect=OSError("network down")):
            server.download_model_worker(server.TEXT_MODEL_KEY)
        self.addCleanup(
            server.get_model_state(server.TEXT_MODEL_KEY)["download"].update, server.make_download_state()
        )
        status = self.status(server.TEXT_MODEL_KEY)
        self.assertTrue(status["ready"])
        self.assertEqual(status["download"]["error"], "network down")

    def test_an_unreadable_image_is_a_client_error(self):
        response = self.client.post(
            "/ocr/text", json={"image_bytes_base64": base64.b64encode(b"not an image").decode("ascii")}
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("Image illisible", response.json()["error"])


class UnloadTests(LocalServerTests):
    def test_one_model_or_all_of_them_can_be_released(self):
        for model_key in server.MODEL_CONFIGS:
            self.client.post("/model/load", params={"model_key": model_key})

        self.assertEqual(self.client.post("/model/unload", params={"model_key": "surya"}).json(), {"ok": True})
        loaded = {key for key in server.MODEL_CONFIGS if self.status(key)["loaded"]}
        self.assertEqual(loaded, {"base", "bbox", "surya_bbox"})

        self.assertEqual(self.client.post("/model/unload").json(), {"ok": True})
        self.assertFalse(any(self.status(key)["loaded"] for key in server.MODEL_CONFIGS))
        self.assertEqual(self.client.post("/model/unload", params={"model_key": "nope"}).status_code, 400)


class LocalAccessTests(LocalServerTests):
    def test_the_launch_token_is_required_on_every_route(self):
        routes = [
            ("GET", "/ready"), ("GET", "/health"), ("GET", "/model/status"), ("POST", "/model/load"),
            ("POST", "/model/unload"), ("POST", "/model/download"), ("POST", "/ocr"), ("POST", "/ocr/text"),
        ]
        self.assertEqual({path for _, path in routes}, {route.path for route in server.app.routes})
        with mock.patch.dict(os.environ, {server.LOCAL_TOKEN_ENV: "launch-secret"}):
            for method, path in routes:
                with self.subTest(path=path):
                    self.assertEqual(self.client.request(method, path).status_code, 401)
                    wrong = {"X-Poneglyph-Token": "other"}
                    self.assertEqual(self.client.request(method, path, headers=wrong).status_code, 401)
            right = {"X-Poneglyph-Token": "launch-secret"}
            self.assertEqual(self.client.get("/ready", headers=right).status_code, 200)

    def test_web_pages_and_rebound_hosts_are_refused_even_without_a_token(self):
        self.assertEqual(self.client.get("/ready").status_code, 200)
        cross_origin = self.client.post("/model/unload", headers={"Origin": "https://attacker.example"})
        self.assertEqual(cross_origin.status_code, 403)
        rebound = self.client.get("/health", headers={"Host": "attacker.example:8765"})
        self.assertEqual(rebound.status_code, 403)


class EngineSelectionTests(unittest.TestCase):
    def test_accelerated_engines_need_cuda_bf16(self):
        torch = types.SimpleNamespace(bfloat16="bfloat16", float16="float16")
        lighton, surya = server.lighton_fast_decode_requested, server.surya_fast_decode_requested
        for requested, model_keys in (
            (lighton, {server.BBOX_MODEL_KEY, server.TEXT_MODEL_KEY}),
            (surya, server.SURYA_MODEL_KEYS),
        ):
            for model_key in server.MODEL_CONFIGS:
                expected = model_key in model_keys
                self.assertEqual(requested(model_key, torch, "cuda", "bfloat16"), expected)
                self.assertFalse(requested(model_key, torch, "cuda", "float16"))
                self.assertFalse(requested(model_key, torch, "cpu", "bfloat16"))


if __name__ == "__main__":
    unittest.main()
