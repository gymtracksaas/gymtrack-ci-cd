import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

SHA = "a" * 40
WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/gymtrack-validation.yml"
GATE = next(
    step["run"]
    for step in yaml.safe_load(WORKFLOW.read_text())["jobs"]["validation-gate"]["steps"]
    if step["name"] == "Require all 63 Auth and API smoke cases to pass"
)


def receipt():
    return {
        "sourceSha": SHA,
        "attempt": "2",
        "result": "passed",
        "cleanup": "passed",
        "ids": sorted(f"{i:x}-{i:x}" for i in range(63)),
        "counts": {"selected": 63, "passed": 63, "failed": 0, "skipped": 0, "durationMs": 38000},
        "projects": [
            {"project": "api", "files": ["authorization.spec.ts"], "count": 31},
            {"project": "chromium-desktop", "files": ["authentication.spec.ts"], "count": 16},
            {"project": "chromium-mobile", "files": ["authentication.spec.ts"], "count": 16},
        ],
    }


class SmokeGateTest(unittest.TestCase):
    def gate(self, value, duplicate=False):
        with tempfile.TemporaryDirectory() as root:
            destination = Path(root) / "smoke-receipts" / "auth-api-smoke-2"
            if value is not None:
                destination.mkdir(parents=True)
                (destination / "receipt.json").write_text(json.dumps(value))
            if duplicate:
                destination.with_name("auth-api-smoke-2-copy").mkdir()
            result = subprocess.run(
                ["bash", "-euo", "pipefail", "-c", GATE],
                cwd=root,
                env={**os.environ, "SOURCE_SHA": SHA, "GITHUB_RUN_ATTEMPT": "2"},
                capture_output=True,
                check=False,
            )
            return result.returncode

    def test_complete_current_receipt(self):
        self.assertEqual(self.gate(receipt()), 0)

    def test_missing_or_duplicate_artifact(self):
        self.assertNotEqual(self.gate(None), 0)
        self.assertNotEqual(self.gate(receipt(), duplicate=True), 0)

    def test_incomplete_or_wrong_source_evidence(self):
        for field, value in [
            ("sourceSha", "b" * 40),
            ("attempt", "1"),
            ("result", "failed"),
            ("cleanup", "failed"),
            ("ids", ["a-a"] * 63),
            ("projects", []),
            ("counts", {**receipt()["counts"], "skipped": 1}),
            ("counts", {**receipt()["counts"], "failed": 1}),
        ]:
            with self.subTest(field=field, value=value):
                self.assertNotEqual(self.gate({**receipt(), field: value}), 0)


if __name__ == "__main__":
    unittest.main()
