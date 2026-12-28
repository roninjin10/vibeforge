"""Exercise the summary command against archived samples without building the workers."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent


class SummaryTest(unittest.TestCase):
    def setUp(self):
        self.report = json.loads((HERE / "m4.json").read_text())

    def run_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "samples.json"
            path.write_text(json.dumps(self.report))
            return subprocess.run([sys.executable, "-B", HERE / "summary.py", path],
                                  text=True, capture_output=True)

    def test_archived_medians(self):
        result = self.run_summary()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("| spectral | 513.37 | 141.77 | 136.83 |", result.stdout)
        self.assertEqual(result.stdout.count("| pixels |"), 2)

    def test_incomplete_capture(self):
        for arch in ("x64", "arm64"):
            with self.subTest(arch=arch):
                rows = self.report.pop(arch)
                result = self.run_summary()
                self.report[arch] = rows
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")

    def test_x64_host_needs_only_x64_samples(self):
        self.report["host"] = "x86_64"
        del self.report["arm64"]
        self.assertEqual(self.run_summary().returncode, 0)

    def test_invalid_last_batch_does_not_print_a_partial_table(self):
        samples = self.report["arm64"]["pixels"]["samplesMs"]["rust"]
        for invalid in (True, 0, -1, float("nan"), float("inf")):
            with self.subTest(invalid=invalid):
                samples[-1] = invalid
                result = self.run_summary()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertIn("invalid samples", result.stderr)
