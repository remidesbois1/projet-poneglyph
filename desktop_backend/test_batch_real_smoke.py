"""Opt-in smoke against an already-running local server and already-loaded weights.

No installer/downloader is called. Run only after explicitly authorizing real inference:
PONEGLYPH_RUN_OCR_SMOKE=1, PONEGLYPH_SMOKE_IMAGE=<existing private crop path>.
"""
import base64
import json
import os
from pathlib import Path
import unittest
from urllib.request import Request, urlopen


@unittest.skipUnless(os.environ.get("PONEGLYPH_RUN_OCR_SMOKE") == "1", "real inference requires explicit opt-in")
class BatchRealSmoke(unittest.TestCase):
    def test_native_literal_transcript_and_pinned_metadata(self):
        # Fixed loopback destination; no arbitrary provider or model path.
        with urlopen("http://127.0.0.1:8765/health", timeout=5) as response:
            health = json.load(response)
        self.assertTrue(health["models"]["base"]["ready"], "Load the installed Poneglyph model first.")
        self.assertFalse(health["models"]["base"]["unsafe_model_override"])
        image = Path(os.environ["PONEGLYPH_SMOKE_IMAGE"]).read_bytes()
        self.assertLessEqual(len(image), 5_000_000)
        payload = json.dumps({"image_bytes_base64": base64.b64encode(image).decode("ascii"),
                              "prompt": "Transcris exactement le texte visible, sans correction. Réponds uniquement par la transcription."}).encode()
        with urlopen(Request("http://127.0.0.1:8765/ocr/text", data=payload,
                             headers={"Content-Type": "application/json"}), timeout=180) as response:
            result = json.load(response)
        self.assertIsInstance(result["text"], str)
        self.assertEqual(result["artifact_revision"], "3d5181ce138e7d92132a741f1e54c3a9e602e129")
        self.assertIn(result["truncated"], (None, True, False))
        self.assertGreater(result["max_new_tokens"], 0)


if __name__ == "__main__":
    unittest.main()
