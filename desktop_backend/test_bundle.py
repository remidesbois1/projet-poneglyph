"""The installer ships an explicit file list: check that it is complete, small and bootable."""

import ast
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TAURI_DIR = ROOT.parent / "frontend" / "src-tauri"
MAX_BUNDLED_BYTES = 2_000_000


def bundled_files():
    config = json.loads((TAURI_DIR / "tauri.conf.json").read_text(encoding="utf-8"))
    return {
        (TAURI_DIR / source).resolve(): Path(target)
        for source, target in config["bundle"]["resources"].items()
    }


def local_imports(path):
    """Names of sibling modules imported anywhere in the file, including inside functions."""
    names = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            names.add(node.module)
    return {name for name in names if (ROOT / f"{name}.py").is_file()}


class BundleTests(unittest.TestCase):
    def test_only_small_runtime_files_are_listed(self):
        sources = bundled_files()
        self.assertTrue(all(source.is_file() for source in sources), "directories are not allowed")
        self.assertLess(sum(source.stat().st_size for source in sources), MAX_BUNDLED_BYTES)
        self.assertEqual([s.name for s in sources if s.name.startswith(("test_", "benchmark_", "fake_"))], [])

    def test_every_local_module_the_server_can_import_is_bundled(self):
        bundled = {source.stem for source in bundled_files() if source.suffix == ".py"}
        needed, pending = set(), ["local_ocr_server"]
        while pending:
            name = pending.pop()
            if name not in needed:
                needed.add(name)
                pending.extend(local_imports(ROOT / f"{name}.py"))
        self.assertEqual(bundled, needed)

    def test_the_bundled_files_alone_start_a_server_locked_by_the_launch_token(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            for source, target in bundled_files().items():
                destination = Path(tmp_dir, target)
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, destination)
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                port = probe.getsockname()[1]
            env = {
                **os.environ,
                "PONEGLYPH_LOCAL_TOKEN": "launch-secret",
                # Never touch the models really installed on this machine.
                "APPDATA": tmp_dir,
                "XDG_DATA_HOME": tmp_dir,
                "HOME": tmp_dir,
                "PYTHONDONTWRITEBYTECODE": "1",
            }
            env.pop("PONEGLYPH_PROMPTS_FILE", None)
            process = subprocess.Popen(
                [sys.executable, "local_ocr_server.py", "--port", str(port)],
                cwd=Path(tmp_dir, "desktop_backend"),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            try:
                self.assertEqual(self.wait_for_ready(process, port), {"ok": True})
                with self.assertRaises(urllib.error.HTTPError) as refused:
                    urllib.request.urlopen(f"http://127.0.0.1:{port}/ready", timeout=5)
                self.assertEqual(refused.exception.code, 401)
                refused.exception.close()
            finally:
                process.kill()
                process.communicate()

    def wait_for_ready(self, process, port):
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}/ready", headers={"X-Poneglyph-Token": "launch-secret"}
        )
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if process.poll() is not None:
                self.fail(f"the bundled server stopped:\n{process.stdout.read()}")
            try:
                with urllib.request.urlopen(request, timeout=2) as response:
                    return json.load(response)
            except OSError:
                time.sleep(0.1)
        self.fail("the bundled server never became ready")

    @unittest.skipUnless(shutil.which("pwsh") or shutil.which("powershell"), "needs PowerShell")
    def test_the_build_script_reads_exit_codes_of_talkative_commands(self):
        script = r"""
$errors = $null
$path = $env:PONEGLYPH_TEST_BUILD_SCRIPT
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$null, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$isFunction = { $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] }
$ast.FindAll($isFunction, $true) | Where-Object Name -like 'Invoke-Native*' | ForEach-Object {
    Invoke-Expression $_.Extent.Text
}
$python = $env:PONEGLYPH_TEST_PYTHON
$ok = Invoke-NativeAllowFailure $python -c "print('6.16.0')"
$failed = Invoke-NativeAllowFailure $python -c "import sys; print('noise'); sys.exit(3)"
if ($ok -isnot [int] -or $ok -ne 0 -or $failed -isnot [int] -or $failed -ne 3) { throw "exit codes: $ok / $failed" }
Invoke-Native $python -c "print('fine')"
try { Invoke-Native $python -c "raise SystemExit(4)" } catch { exit 0 }
throw 'a failed command must stop the build'
"""
        completed = subprocess.run(
            [shutil.which("pwsh") or shutil.which("powershell"), "-NoProfile", "-Command", script],
            env={
                **os.environ,
                "PONEGLYPH_TEST_BUILD_SCRIPT": str(ROOT.parent / "build_desktop.ps1"),
                "PONEGLYPH_TEST_PYTHON": sys.executable,
            },
            capture_output=True,
            text=True,
        )
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)


if __name__ == "__main__":
    unittest.main()
