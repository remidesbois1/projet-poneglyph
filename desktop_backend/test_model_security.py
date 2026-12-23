import hashlib
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import local_ocr_server as server  # noqa: E402
import pinned_dependencies  # noqa: E402


def manifest_for(contents, revision="a" * 40):
    return {
        "repo_id": "example/model",
        "revision": revision,
        "dir_name": "model",
        "trust_remote_code": False,
        "files": [
            {
                "path": relative_path,
                "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            }
            for relative_path, content in contents.items()
        ],
    }


def runtime_contents(prefix=b"safe"):
    return {
        relative_path: prefix + relative_path.encode("utf-8")
        for relative_path in sorted(server.RUNTIME_MODEL_FILES)
    }


def write_contents(root: Path, contents) -> None:
    root.mkdir(parents=True, exist_ok=True)
    for relative_path, content in contents.items():
        path = root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)


class ModelRegistryTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(self.reset_state)
        self.reset_state()

    @staticmethod
    def reset_state():
        state = server.get_model_state(server.BBOX_MODEL_KEY)
        server.clear_loaded_model_state(state)
        state["integrity_error"] = None
        state["load_error"] = None

    def test_embedded_registry_has_immutable_verified_weight_pins(self):
        expected = {
            "bbox": (
                "fb35b7f4f99b282d5c2867d5cf23e66df0d03925",
                2011367496,
                "4fbe0b8304b36442edb00045ae378e5585b64936840744a81976c6465d6b7470",
            ),
            "base": (
                "3d5181ce138e7d92132a741f1e54c3a9e602e129",
                2011367496,
                "941647735280ef32d60fd575ddf8103e5526ff36edb8d1778ca953e2f5b16153",
            ),
            "surya": (
                "24a589633c9c4b57663bfc019b132f11b45f9eb8",
                1331461328,
                "8fa50e74b2ae134e5a8f0269cee2f8a41cfd586096bb8891eb1f3bd676b1dca7",
            ),
            "surya_bbox": (
                "671cfe63672286ccfe629079a8d57f7ed967f3d5",
                1331461328,
                "67167ac7ce6fd3e87744ee554a7af0c214dc6ec1d059e4d79442803b6a8db065",
            ),
        }
        for model_key, (revision, size, sha256) in expected.items():
            entry = server.model_registry_entry(model_key)
            weight = next(item for item in entry["files"] if item["path"] == "model.safetensors")
            self.assertEqual(entry["revision"], revision)
            self.assertIs(entry["trust_remote_code"], False)
            self.assertEqual(weight["size"], size)
            self.assertEqual(weight["sha256"], sha256)

    def test_registry_integrity_anchor_rejects_tampering(self):
        payload = server.MODEL_REGISTRY_PATH.read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp_dir:
            tampered_path = Path(tmp_dir, "model_registry.json")
            tampered_path.write_text(
                payload.replace("Remidesbois/", "attacker/", 1),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(RuntimeError, "ancre intégrée"):
                server.load_model_registry(tampered_path)

    def test_manifest_verifier_rejects_missing_wrong_size_and_wrong_hash(self):
        contents = {"config.json": b"{}", "model.safetensors": b"weights"}
        manifest = manifest_for(contents)
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            write_contents(root, contents)
            server.verify_snapshot_against_manifest(root, manifest)

            (root / "config.json").unlink()
            with self.assertRaisesRegex(server.ModelIntegrityError, "absent"):
                server.verify_snapshot_against_manifest(root, manifest)

            (root / "config.json").write_bytes(b"too-long")
            with self.assertRaisesRegex(server.ModelIntegrityError, "Taille invalide"):
                server.verify_snapshot_against_manifest(root, manifest)

            (root / "config.json").write_bytes(b"[]")
            with self.assertRaisesRegex(server.ModelIntegrityError, "SHA256 invalide"):
                server.verify_snapshot_against_manifest(root, manifest)

            (root / "config.json").write_bytes(contents["config.json"])
            (root / "adapter_config.json").write_text("{}", encoding="utf-8")
            with self.assertRaisesRegex(server.ModelIntegrityError, "Fichiers inattendus"):
                server.verify_snapshot_against_manifest(
                    root,
                    manifest,
                    reject_unexpected=True,
                )

            (root / "adapter_config.json").unlink()
            (root / "unexpected.py").write_text("raise SystemExit", encoding="utf-8")
            with self.assertRaisesRegex(server.ModelIntegrityError, "exécutables hors manifeste"):
                server.verify_snapshot_against_manifest(
                    root,
                    manifest,
                    reject_unexpected=True,
                )

    def test_download_uses_revision_allowlist_and_promotes_verified_staging(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="b" * 40)
        calls = []

        def fake_snapshot_download(**kwargs):
            calls.append(kwargs)
            write_contents(Path(kwargs["local_dir"]), contents)
            Path(kwargs["local_dir"], ".cache").mkdir()
            return kwargs["local_dir"]

        fake_hub = types.SimpleNamespace(snapshot_download=fake_snapshot_download)
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "model")
            destination.mkdir()
            (destination / "old.txt").write_text("old", encoding="utf-8")
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(sys.modules, {"huggingface_hub": fake_hub}),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
            ):
                server.download_model(server.BBOX_MODEL_KEY)

            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0]["repo_id"], manifest["repo_id"])
            self.assertEqual(calls[0]["revision"], manifest["revision"])
            self.assertEqual(set(calls[0]["allow_patterns"]), set(contents))
            self.assertFalse((destination / "old.txt").exists())
            self.assertTrue((destination / server.MODEL_INSTALL_METADATA_FILENAME).is_file())
            server.verify_snapshot_against_manifest(destination, manifest)

    def test_failed_staging_keeps_previous_installation(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="c" * 40)

        def fake_snapshot_download(**kwargs):
            corrupted = dict(contents)
            corrupted["config.json"] = b"x" * len(contents["config.json"])
            write_contents(Path(kwargs["local_dir"]), corrupted)
            return kwargs["local_dir"]

        fake_hub = types.SimpleNamespace(snapshot_download=fake_snapshot_download)
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "model")
            destination.mkdir()
            (destination / "old.txt").write_text("preserved", encoding="utf-8")
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(sys.modules, {"huggingface_hub": fake_hub}),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
            ):
                with self.assertRaisesRegex(server.ModelIntegrityError, "SHA256 invalide"):
                    server.download_model(server.BBOX_MODEL_KEY)

            self.assertEqual((destination / "old.txt").read_text(encoding="utf-8"), "preserved")
            self.assertEqual(list(Path(tmp_dir).glob(".model.staging-*")), [])

    def test_interrupted_download_resumes_from_the_files_already_received(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="9" * 40)
        partial = Path(".cache", "huggingface", "download", "weights.incomplete")
        attempts = []

        def fake_snapshot_download(**kwargs):
            staging = Path(kwargs["local_dir"])
            attempts.append((staging, (staging / partial).is_file()))
            if len(attempts) == 1:
                (staging / partial).parent.mkdir(parents=True)
                (staging / partial).write_bytes(b"half of the weights")
                raise ConnectionError("network down")
            write_contents(staging, contents)

        fake_hub = types.SimpleNamespace(snapshot_download=fake_snapshot_download)
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "model")
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "MODEL_CONFIGS", {server.BBOX_MODEL_KEY: server.MODEL_CONFIGS["bbox"]}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(sys.modules, {"huggingface_hub": fake_hub}),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
            ):
                with self.assertRaises(ConnectionError):
                    server.download_model(server.BBOX_MODEL_KEY)
                self.assertFalse(destination.exists())
                # A restart in between must not throw the partial files away.
                server.purge_model_leftovers()
                server.download_model(server.BBOX_MODEL_KEY)

            self.assertEqual([found for _, found in attempts], [False, True])
            self.assertEqual(attempts[0][0], attempts[1][0])
            server.verify_snapshot_against_manifest(destination, manifest, reject_unexpected=True)
            self.assertEqual([path.name for path in Path(tmp_dir).iterdir()], ["model"])

    def test_startup_purge_removes_only_obsolete_leftovers(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="8" * 40)
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            destination = root / "model"
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "MODEL_CONFIGS", {server.BBOX_MODEL_KEY: server.MODEL_CONFIGS["bbox"]}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
            ):
                for name in (".model.staging-abc123", ".model.staging-" + "8" * 12, ".model.backup-1",
                             ".model.before-manual", "other-model"):
                    (root / name).mkdir()
                server.purge_model_leftovers()
                # Without a valid installation the backup may be the only copy left.
                self.assertEqual(
                    {path.name for path in root.iterdir()},
                    {".model.staging-" + "8" * 12, ".model.backup-1", ".model.before-manual", "other-model"},
                )
                write_contents(destination, contents)
                server.purge_model_leftovers()
                self.assertFalse((root / ".model.backup-1").exists())
                self.assertTrue((root / ".model.before-manual").exists())

    def test_download_is_refused_up_front_when_the_disk_is_too_small(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "models", "model")
            disk = types.SimpleNamespace(free=1_000_000_000)
            with (
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
                mock.patch.object(server.shutil, "disk_usage", return_value=disk),
                mock.patch.object(server, "download_model") as download,
            ):
                response = server.model_download(server.BBOX_MODEL_KEY)
                self.assertEqual(response.status_code, 500)
                self.assertIn("Espace disque insuffisant : 2,6 Go nécessaires, 1,0 Go libres",
                              json.loads(response.body)["error"])
                download.assert_not_called()

                # Bytes already received no longer need free space.
                staging = server.model_staging_dir(server.BBOX_MODEL_KEY)
                staging.mkdir()
                with mock.patch.object(server, "directory_size_bytes", return_value=1_900_000_000):
                    server.ensure_free_disk_space(server.BBOX_MODEL_KEY)

    def test_promotion_rolls_back_when_activation_rename_fails(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            destination = root / "model"
            staging = root / ".model.staging-test"
            destination.mkdir()
            staging.mkdir()
            (destination / "old.txt").write_text("preserved", encoding="utf-8")
            (staging / "new.txt").write_text("new", encoding="utf-8")
            real_replace = os.replace

            def fail_staging_activation(source, target):
                if Path(source) == staging:
                    raise OSError("simulated activation failure")
                return real_replace(source, target)

            with mock.patch.object(server.os, "replace", side_effect=fail_staging_activation):
                with self.assertRaisesRegex(OSError, "simulated activation failure"):
                    server.promote_staged_model(staging, destination)

            self.assertEqual(
                (destination / "old.txt").read_text(encoding="utf-8"),
                "preserved",
            )
            self.assertTrue(staging.is_dir())

    def test_orphaned_valid_backup_is_recovered(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="e" * 40)
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "model")
            backup = Path(tmp_dir, ".model.backup-123")
            write_contents(backup, contents)
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
                mock.patch.object(
                    server,
                    "get_torch",
                    side_effect=RuntimeError("stop after recovery"),
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "stop after recovery"):
                    server.load_model(server.BBOX_MODEL_KEY)

            self.assertTrue(destination.is_dir())
            self.assertFalse(backup.exists())

    def test_non_default_model_dir_requires_explicit_unsafe_flag(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            override = str(Path(tmp_dir, "custom"))
            with mock.patch.dict(
                os.environ,
                {
                    "PONEGLYPH_BBOX_MODEL_DIR": override,
                    server.UNSAFE_MODEL_DIR_OVERRIDE_ENV: "0",
                },
                clear=False,
            ):
                with self.assertRaisesRegex(RuntimeError, server.UNSAFE_MODEL_DIR_OVERRIDE_ENV):
                    server.get_model_dir(server.BBOX_MODEL_KEY)

            with mock.patch.dict(
                os.environ,
                {
                    "PONEGLYPH_BBOX_MODEL_DIR": override,
                    server.UNSAFE_MODEL_DIR_OVERRIDE_ENV: "1",
                },
                clear=False,
            ):
                self.assertEqual(server.get_model_dir(server.BBOX_MODEL_KEY), override)
                self.assertTrue(server.model_uses_unsafe_dir_override(server.BBOX_MODEL_KEY))
                with self.assertRaisesRegex(RuntimeError, "téléchargement est désactivé"):
                    server.download_model(server.BBOX_MODEL_KEY)

    def test_rejected_override_returns_degraded_endpoint_payloads(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            override = str(Path(tmp_dir, "custom"))
            with mock.patch.dict(
                os.environ,
                {
                    "PONEGLYPH_BBOX_MODEL_DIR": override,
                    server.UNSAFE_MODEL_DIR_OVERRIDE_ENV: "0",
                },
                clear=False,
            ):
                status = server.model_status(server.BBOX_MODEL_KEY)
                self.assertFalse(status["installed"])
                self.assertEqual(status["model_dir"], "")
                self.assertIn(server.UNSAFE_MODEL_DIR_OVERRIDE_ENV, status["error"])
                self.assertEqual(server.model_load(server.BBOX_MODEL_KEY).status_code, 500)
                self.assertEqual(server.model_download(server.BBOX_MODEL_KEY).status_code, 500)
                health = server.health()
                self.assertIn(server.BBOX_MODEL_KEY, health["models"])
                self.assertFalse(health["models"][server.BBOX_MODEL_KEY]["installed"])

    def test_load_rejects_same_size_corruption_before_transformers(self):
        contents = runtime_contents()
        manifest = manifest_for(contents, revision="d" * 40)
        with tempfile.TemporaryDirectory() as tmp_dir:
            destination = Path(tmp_dir, "model")
            write_contents(destination, contents)
            original = contents["config.json"]
            (destination / "config.json").write_bytes(b"x" * len(original))
            with (
                mock.patch.dict(server.MODEL_REGISTRY, {server.BBOX_MODEL_KEY: manifest}),
                mock.patch.object(server, "default_app_model_dir", return_value=str(destination)),
                mock.patch.dict(os.environ, {"PONEGLYPH_BBOX_MODEL_DIR": ""}, clear=False),
                mock.patch.object(server, "get_torch") as get_torch,
            ):
                with self.assertRaisesRegex(RuntimeError, "contrôle d'intégrité"):
                    server.load_model(server.BBOX_MODEL_KEY)
                get_torch.assert_not_called()
                status = server.model_status_payload(server.BBOX_MODEL_KEY)
                self.assertFalse(status["installed"])
                self.assertIn("SHA256 invalide", status["integrity_error"])

    def test_flash_attention_kernel_is_pinned_and_offline_only(self):
        install_calls = []
        sentinel = object()

        def install_kernel(repo_id, revision, **kwargs):
            install_calls.append((repo_id, revision, kwargs))
            return "flash_attn_2_cuda", Path("cached-variant")

        fake_kernels = types.SimpleNamespace(
            install_kernel=install_kernel,
            get_local_kernel=lambda path, package: sentinel,
        )
        with mock.patch.dict(sys.modules, {"kernels": fake_kernels}):
            self.assertIs(
                pinned_dependencies.load_pinned_flash_attention_kernel(),
                sentinel,
            )

        self.assertEqual(
            install_calls,
            [
                (
                    pinned_dependencies.FLASH_ATTN_KERNEL_REPO_ID,
                    pinned_dependencies.FLASH_ATTN_KERNEL_REVISION,
                    {"local_files_only": True},
                )
            ],
        )
        self.assertRegex(pinned_dependencies.FLASH_ATTN_KERNEL_REVISION, r"^[0-9a-f]{40}$")
        self.assertEqual(
            server.transformer_attention_attempts("cuda"),
            [
                ("sdpa", {"attn_implementation": "sdpa"}),
                ("default", {}),
            ],
        )


if __name__ == "__main__":
    unittest.main()
