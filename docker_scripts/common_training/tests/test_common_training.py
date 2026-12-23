"""CPU-only tests of the shared training helpers: no GPU, network, Docker or credentials."""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from common_training import bubbles, docker_guard, env, metrics, page_images, pins, provider, publish_guard, splits  # noqa: E402


def quiet(function, *args, **kwargs):
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        result = function(*args, **kwargs)
    return result, output.getvalue()


class SplitTests(unittest.TestCase):
    PAGES = {f"one-piece:{number}": 100 for number in range(1, 11)}

    def test_versioned_manifest_is_intact_and_has_every_split(self):
        manifest = splits.load_manifest()
        self.assertEqual(set(manifest["tomes"].values()), {*splits.SPLITS, splits.BLIND})

    def test_build_is_deterministic_and_reaches_the_shares(self):
        first = splits.build_manifest(self.PAGES)
        self.assertEqual(first, splits.build_manifest(dict(reversed(self.PAGES.items()))))
        counts = [list(first["tomes"].values()).count(name) for name in splits.SPLITS]
        self.assertEqual(counts, [6, 2, 2])

    def test_known_tomes_never_move_when_tomes_are_added(self):
        first = splits.build_manifest(self.PAGES)
        second = splits.build_manifest({**self.PAGES, "one-piece:11": 5000, "naruto:1": 5000}, previous=first)
        self.assertEqual({tome: second["tomes"][tome] for tome in self.PAGES}, first["tomes"])

    def test_a_used_tome_cannot_become_blind(self):
        first = splits.build_manifest(self.PAGES)
        used = next(tome for tome, split in first["tomes"].items() if split == "train")
        with self.assertRaisesRegex(ValueError, "no longer be a blind tome"):
            splits.build_manifest(self.PAGES, blind=[used], previous=first)

    def test_pages_follow_their_tome_and_blind_pages_stay_out(self):
        manifest = splits.build_manifest(self.PAGES, blind=["one-piece:12"])
        pages = {str(100 * number + page): f"one-piece:{number}" for number in [*range(1, 11), 12] for page in range(3)}
        result, output = quiet(splits.split_pages, pages, manifest)
        exported = [page for ids in result.values() for page in ids]
        self.assertEqual(len(exported), 30)
        self.assertFalse([page for page in exported if page.startswith("12")])
        self.assertIn("3 blind pages", output)
        for name, ids in result.items():
            self.assertEqual({manifest["tomes"][pages[page]] for page in ids}, {name})

    def test_unknown_tome_gets_the_same_split_whatever_else_is_exported(self):
        manifest = splits.build_manifest(self.PAGES)
        self.assertIn(splits.tome_split("bleach:3", manifest), splits.SPLITS)
        larger = splits.build_manifest({**self.PAGES, "naruto:1": 100}, previous=manifest)
        self.assertEqual(splits.tome_split("bleach:3", manifest), splits.tome_split("bleach:3", larger))

    def test_edited_manifest_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "manifest.json")
            manifest = splits.build_manifest(self.PAGES)
            manifest["tomes"]["one-piece:1"] = "test" if manifest["tomes"]["one-piece:1"] != "test" else "train"
            path.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "edited by hand"):
                splits.load_manifest(path)


    def test_historical_split_wins_for_a_model_trained_again(self):
        manifest = splits.build_manifest(self.PAGES)
        tomes = {str(page): f"one-piece:{page}" for page in range(1, 11)}
        test_page = next(page for page, tome in tomes.items() if manifest["tomes"][tome] == "test")
        history = {"train": [int(test_page)], "val": [], "test": []}
        with patch.object(splits, "historical_split", lambda _: history):
            result, _ = quiet(splits.split_pages, tomes, manifest, "old-model")
        self.assertIn(test_page, result["train"])
        self.assertEqual(sum(map(len, result.values())), 10)
        with self.assertRaisesRegex(ValueError, "unknown"):
            splits.split_pages(tomes, manifest, "lighton-bubble")

    def test_comparable_pages_exclude_everything_a_model_saw(self):
        history = {"a": {"train": [1], "val": [2], "test": [3]}, "b": {"test": [3, 4]}}
        with patch.object(splits, "historical_split", history.__getitem__):
            self.assertEqual(splits.comparable_pages([1, 2, 3, 4, 5], "a"), {"3", "4", "5"})
            self.assertEqual(splits.comparable_pages([1, 2, 3, 4, 5], "a", "b"), {"3", "4"})

    def test_published_page_benchmarks_share_35_clean_pages(self):
        surya_test = splits.historical_split("surya-bbox")["test"]
        self.assertEqual((len(surya_test), len(splits.comparable_pages(surya_test, "lighton-bbox"))), (166, 35))


class PinTests(unittest.TestCase):
    def test_hub_models_never_float(self):
        self.assertRegex(pins.pinned_revision("datalab-to/surya-ocr-2"), "^[0-9a-f]{40}$")
        self.assertIsNone(pins.pinned_revision(Path(__file__).parent))
        self.assertEqual(pins.pinned_revision("someone/model", "abc"), "abc")
        with self.assertRaisesRegex(ValueError, "no pinned revision"):
            pins.pinned_revision("someone/model")


class FakeQuery:
    """Minimal PostgREST stand-in: pages of rows, always sorted by id when asked."""

    def __init__(self, tables):
        self.tables = tables

    def table(self, name):
        self.name, self.ordered = name, False
        return self

    def select(self, _columns):
        return self

    def eq(self, column, value):
        self.filter = (column, value)
        return self

    def order(self, column):
        self.ordered = column == "id"
        return self

    def range(self, start, stop):
        self.bounds = (start, stop + 1)
        return self

    def execute(self):
        rows = [row for row in self.tables[self.name] if row[self.filter[0]] == self.filter[1]]
        if self.ordered:
            rows = sorted(rows, key=lambda row: row["id"])
        return SimpleNamespace(data=rows[slice(*self.bounds)])


def bubble(identifier, provenance="legacy_unknown", status="Validé", tome=1):
    return {
        "id": identifier, "id_page": identifier // 2, "statut": status, "transcription_provenance": provenance,
        "pages": {"url_image": "r2://x/y", "chapitres": {"tomes": {"numero": tome, "mangas": {"slug": "one-piece"}}}},
    }


class BubbleTests(unittest.TestCase):
    def test_reads_every_page_of_the_filtered_view_in_id_order(self):
        rows = [bubble(index) for index in (5, 3, 1, 4, 2)] + [bubble(6, status="Rejeté")]
        result, output = quiet(bubbles.fetch_validated_bubbles, FakeQuery({bubbles.TRAINING_VIEW: rows}), page_size=2)
        self.assertEqual([row["id"] for row in result], [1, 2, 3, 4, 5])
        self.assertIn("'legacy_unknown': 5", output)

    def test_human_only_reads_the_ground_truth_view(self):
        tables = {bubbles.TRAINING_VIEW: [bubble(1)], bubbles.HUMAN_VIEW: [bubble(2, "human_corrected")]}
        with patch.dict(os.environ, {"PONEGLYPH_HUMAN_ONLY": "1"}):
            result, _ = quiet(bubbles.fetch_validated_bubbles, FakeQuery(tables))
        self.assertEqual([row["id"] for row in result], [2])

    def test_machine_consensus_never_becomes_ground_truth(self):
        with self.assertRaisesRegex(RuntimeError, "machine-consensus"):
            bubbles.fetch_validated_bubbles(FakeQuery({bubbles.TRAINING_VIEW: [bubble(1, "consensus_only")]}))

    def test_page_tomes_needs_a_tome(self):
        self.assertEqual(bubbles.page_tomes([bubble(2, tome=7)]), {"1": "one-piece:7"})
        with self.assertRaisesRegex(ValueError, "no manga or tome"):
            bubbles.page_tomes([{"id_page": 1, "pages": {"url_image": "x"}}])


class TrainingEnvironmentTests(unittest.TestCase):
    KEYS = {"SUPABASE_SERVICE_ROLE_KEY": "db", "R2_SECRET_ACCESS_KEY": "r2", "RUNPOD_API_KEY": "pod",
            "RUNPOD_POD_ID": "id", "HF_TOKEN": "write", "HF_READ_TOKEN": "read", "SURYA_TRAIN_BATCH": "4"}

    def test_only_exports_receive_the_provider_keys(self):
        with patch.dict(os.environ, self.KEYS, clear=True):
            self.assertEqual(env.step_environment("export_dataset.py"), self.KEYS)
            expected = {"RUNPOD_POD_ID": "id", "SURYA_TRAIN_BATCH": "4", "HF_TOKEN": "read"}
            self.assertEqual(env.step_environment("train.py"), expected)
            with self.assertRaises(RuntimeError), env.without_provider_keys():
                self.assertEqual(dict(os.environ), expected)
                raise RuntimeError
            self.assertEqual(dict(os.environ), self.KEYS)


class PageImageTests(unittest.TestCase):
    BUCKET = "poneglyph-pages-private"

    def test_private_reference_contract(self):
        self.assertEqual(
            page_images.parse_r2_reference("r2://poneglyph-pages-private/tome-27/page%201.avif", self.BUCKET),
            (self.BUCKET, "tome-27/page 1.avif"),
        )
        for reference in (
            "r2://other-bucket/page.avif", "r2://poneglyph-pages-private/../page.avif",
            "r2://poneglyph-pages-private/foo%2Fbar.avif", "r2://poneglyph-pages-private/page.avif?download=1",
            " r2://poneglyph-pages-private/page.avif",
        ):
            with self.subTest(reference), self.assertRaises(ValueError):
                page_images.parse_r2_reference(reference, self.BUCKET)

    def download(self, pages, missing=()):
        content = io.BytesIO()
        page_images.Image.new("RGB", (16, 16)).save(content, "PNG")

        def get_object(*, Bucket, Key):
            if Key in missing:
                raise OSError("not found")
            return {"Body": contextlib.closing(io.BytesIO(content.getvalue()))}

        client = SimpleNamespace(get_object=get_object)
        with patch.dict(os.environ, {"R2_PAGES_BUCKET_NAME": self.BUCKET}), \
                patch.object(page_images, "create_r2_client", lambda *_: client), contextlib.redirect_stderr(io.StringIO()):
            return quiet(page_images.download_pages, {k: {"url_image": f"r2://{self.BUCKET}/{v}"} for k, v in pages.items()})[0]

    @unittest.skipUnless(__import__("importlib.util").util.find_spec("botocore"), "needs botocore")
    def test_private_pages_are_read_and_a_missing_page_stops_the_export(self):
        self.assertEqual(self.download({1: "a.png"})[1].size, (16, 16))
        with self.assertRaisesRegex(RuntimeError, "refusing to create a partial dataset"):
            self.download({1: "a.png", 2: "b.png"}, missing=("b.png",))


    def test_pages_are_streamed_in_order_by_chunks(self):
        chunks = []
        with patch.object(page_images, "download_pages", lambda pages, *_: chunks.append(list(pages)) or dict(pages)):
            self.assertEqual(list(page_images.iter_pages({3: "c", 1: "a", 2: "b"}, chunk=2)), [(3, "c"), (1, "a"), (2, "b")])
        self.assertEqual(chunks, [[3, 1], [2]])


class MetricTests(unittest.TestCase):
    def test_bubble_rates_are_corpus_rates(self):
        report = metrics.bubble_metrics([
            {"reference": "abcdefghij", "prediction": "abcdefghiX"},
            {"reference": "ab", "prediction": "ab"},
        ])
        self.assertEqual(report["protocol"], "bubble-cer-v1")
        self.assertAlmostEqual(report["cer"], 1 / 12)
        self.assertAlmostEqual(report["wer"], 1 / 2)
        self.assertEqual(report["exact_match"], 0.5)

    def test_only_unicode_form_and_spaces_are_normalized(self):
        self.assertEqual(metrics.text_counts("é  a\n", "e\u0301 a")["char_edits"], 0)
        for reference, prediction in (("Non", "non"), ("L'or", "L’or"), ("Oh…", "Oh..."), ('"Oui"', "Oui")):
            self.assertGreater(metrics.text_counts(reference, prediction)["char_edits"], 0)

    def test_empty_evaluation_is_an_error(self):
        for score in (metrics.bubble_metrics, metrics.page_metrics):
            with self.assertRaises(ValueError):
                score([])

    def test_bootstrap_resamples_whole_pages(self):
        samples = [{"page_id": 1, "reference": "aaaa", "prediction": "bbbb"}] * 5
        samples += [{"page_id": 2, "reference": "aaaa", "prediction": "aaaa"}] * 5
        interval = metrics.page_bootstrap(samples, iterations=400)
        # With two pages, a draw is all wrong, all right or half: bubbles never mix freely.
        self.assertEqual((interval["pages"], interval["cer_ci95"]), (2, [0.0, 1.0]))

    def test_iou_and_giou(self):
        self.assertAlmostEqual(metrics.box_iou([0, 0, 10, 10], [5, 0, 15, 10]), 1 / 3)
        self.assertEqual(metrics.box_iou([0, 0, 1, 1], [5, 5, 6, 6]), 0)
        self.assertAlmostEqual(metrics.box_giou([0, 0, 1, 1], [3, 0, 4, 1]), -0.5)
        self.assertEqual(metrics.box_iou([1, 1, 1, 1], [1, 1, 1, 1]), 0)

    def test_greedy_matching_is_one_to_one_and_best_first(self):
        items = [{"bbox": box} for box in ([0, 0, 10, 10], [1, 0, 11, 10])]
        pairs, missed, extra = metrics.match_greedy(items, [{"bbox": [0, 0, 10, 10]}])
        self.assertEqual((pairs, missed, extra), ([(0, 0, 1.0)], [], [1]))

    @unittest.skipUnless(__import__("importlib.util").util.find_spec("scipy"), "needs scipy")
    def test_page_score_charges_missed_and_extra_bubbles(self):
        def item(text, x):
            return {"text": text, "bbox": [x, 0, x + 10, 10]}

        page = {"gt_items": [item("abcd", 0), item("efgh", 50)], "pred_items": [item("abcd", 0)]}
        self.assertEqual(metrics.page_metrics([page])["cer"], 0.5)
        self.assertEqual(metrics.page_metrics([page])["recall@0_5"], 0.5)
        page["pred_items"] += [item("efgh", 50), item("zz", 90)]
        report = metrics.page_metrics([page])
        self.assertEqual((report["cer"], report["exact_bubble_rate"]), (0.25, 1.0))
        self.assertAlmostEqual(report["precision@0_5"], 2 / 3)
        self.assertEqual(metrics.page_metrics([{"gt_items": [], "pred_items": []}])["cer"], 0)

    @unittest.skipUnless(__import__("importlib.util").util.find_spec("numpy"), "needs numpy")
    def test_legacy_page_score_ignores_missed_bubbles(self):
        page = {
            "page_id": 1, "gt_text": "a", "pred_text": "a", "inference_time": 2.0,
            "gt_items": [{"text": "abcd", "bbox": [0, 0, 10, 10]}, {"text": "efgh", "bbox": [50, 0, 60, 10]}],
            "pred_items": [{"text": "abcX", "bbox": [0, 0, 10, 10]}],
        }
        report = metrics.legacy_page_metrics([page])
        self.assertEqual((report["protocol"], report["cer"], report["recall@0_5"]), ("page-matched-v0", 0.25, 0.5))
        self.assertEqual(metrics.legacy_page_metrics([{"gt_items": [], "pred_items": [], "error": "x"}])["cer"], 1.0)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.write("config.json", "{}")
        self.write("model.safetensors", "weights")

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return path

    def upload(self, **kwargs):
        calls = []
        api = SimpleNamespace(upload_folder=lambda **call: calls.append(call))
        _, output = quiet(publish_guard.publish_folder, api, self.root, "me/model", "message", **kwargs)
        return calls[0]["allow_patterns"], output

    def test_uploads_an_explicit_list_and_reports_what_stays(self):
        for name in ("runs/val_batch0.jpg", "samples/page.png", "predictions.csv", "benchmark_test.json", ".env"):
            self.write(name, "private")
        names, output = self.upload()
        self.assertEqual(names, ["config.json", "model.safetensors"])
        self.assertIn("samples/page.png", output)

    def test_listed_private_content_stops_the_upload(self):
        cases = {
            "report.json": json.dumps({"metrics": {"cer": 0}, "samples": [{"reference": "Bonjour"}]}),
            "nested.json": json.dumps({"runs": [{"best": {"gt_text": "Bonjour"}}]}),
            "rows.jsonl": "{}",
            "rows.csv": "id,prediction\n1,Bonjour\n",
            "sheet.png": "image",
            "notes.txt": "hf_" + "a" * 34,
        }
        for name, content in cases.items():
            with self.subTest(name):
                path = self.write(name, content)
                with self.assertRaises(publish_guard.PublicationRefused):
                    self.upload(extra=(name,))
                path.unlink()

    def test_charts_must_be_named(self):
        self.write("training_curves.png", "chart")
        self.assertIn("training_curves.png", self.upload(plots=("training_curves.png",))[0])

    def test_subfolders_are_never_implicit(self):
        self.write("checkpoint-1/config.json", "{}")
        self.write("onnx/model.onnx", "graph")
        self.assertEqual(self.upload(extra=("onnx/*.onnx",))[0], ["config.json", "model.safetensors", "onnx/model.onnx"])

    def test_public_report_keeps_aggregates_only(self):
        source = self.write("full.json", json.dumps({
            "metrics": {"cer": 0.1, "per_sample": [1]}, "slices": {"short": {"cer": 0.2}},
            "samples": [{"reference": "Bonjour", "prediction": "Bonjour"}], "top_20_worst_errors": [],
        }))
        report = json.loads(publish_guard.write_public_report(source, self.root / "benchmark.json").read_text("utf-8"))
        self.assertEqual(report, {"metrics": {"cer": 0.1}, "slices": {"short": {"cer": 0.2}}})
        self.assertIn("benchmark.json", self.upload(extra=("benchmark.json",))[0])


class DockerGuardTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ("job/train.py", "job/dataset/train/page_1.jpg", "job/.env", "job/readme.md"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("content", encoding="utf-8")
        self.dockerfile = self.root / "job" / "Dockerfile"
        self.dockerfile.write_text("FROM x\nCOPY job /app\n", encoding="utf-8")

    def ignore(self, *rules):
        (self.root / "job" / "Dockerfile.dockerignore").write_text("\n".join(rules), encoding="utf-8")

    def check(self):
        return sorted(docker_guard.check_context(self.dockerfile, self.root))

    def test_pages_and_env_files_are_refused(self):
        with self.assertRaises(SystemExit) as caught:
            self.check()
        self.assertIn("job/.env", str(caught.exception))
        self.assertIn("job/dataset/train/page_1.jpg", str(caught.exception))

    def test_allow_list_passes_and_last_rule_wins(self):
        self.ignore("**", "!job/*.py")
        self.assertEqual(self.check(), ["job/train.py"])
        self.ignore("**", "!job", "job/dataset", "**/.env*", "job/*.md", "job/Dockerfile*")
        self.assertEqual(self.check(), ["job/train.py"])

    def test_files_that_are_not_copied_do_not_matter(self):
        self.dockerfile.write_text("FROM x\nCOPY --chown=1 \\\n  job/*.py /app/\nCOPY --from=build /job /app\n", encoding="utf-8")
        self.assertEqual(self.check(), ["job/train.py"])

    def test_secret_inside_a_source_file_is_refused(self):
        self.ignore("**", "!job/*.py")
        (self.root / "job/train.py").write_text("TOKEN='hf_" + "b" * 34 + "'", encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "contains a secret"):
            self.check()

    def test_every_training_image_of_the_repository_is_clean(self):
        repository = Path(__file__).resolve().parents[3]
        dockerfiles = sorted((repository / "docker_scripts").glob("*/Dockerfile"))
        self.assertTrue(dockerfiles)
        for dockerfile in dockerfiles:
            with self.subTest(dockerfile.parent.name):
                sources = docker_guard.copied_sources(dockerfile)
                from_root = any(source.literal.startswith("docker_scripts/") for source in sources)
                files = docker_guard.check_context(dockerfile, repository if from_root else dockerfile.parent)
                self.assertEqual(bool(files), bool(sources))


class ProviderTests(unittest.TestCase):
    ENV = {"RUNPOD_POD_ID": "pod", "RUNPOD_API_KEY": "rpa_secret", "RUNPOD_TERMINATE_ON_EXIT": "1"}

    def terminate(self, post):
        with patch.dict(os.environ, self.ENV), patch.object(provider.requests, "post", post):
            return quiet(provider.RunPodTrainingProvider().terminate_runpod)[1]

    def test_key_travels_in_the_header_only(self):
        calls = []

        def post(url, **kwargs):
            calls.append((url, kwargs))
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"data": {}})

        self.assertIn("terminated", self.terminate(post))
        url, kwargs = calls[0]
        self.assertNotIn("rpa_secret", url + json.dumps(kwargs["json"]))
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer rpa_secret")

    def test_failure_is_loud_and_never_prints_the_key(self):
        def post(url, **_):
            raise provider.requests.ConnectionError(f"{url}?api_key=rpa_secret")

        def refused(*_, **__):
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"errors": [{"message": "rpa_secret"}]})

        for call in (post, refused):
            output = self.terminate(call)
            self.assertIn("STILL RUNNING", output)
            self.assertNotIn("rpa_secret", output)


if __name__ == "__main__":
    unittest.main()
