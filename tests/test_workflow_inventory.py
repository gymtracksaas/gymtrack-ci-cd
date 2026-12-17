import json
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github/workflows/gymtrack-validation.yml"
DOCUMENT = yaml.safe_load(WORKFLOW.read_text())
JOBS = DOCUMENT["jobs"]
DISPATCH = next(value for key, value in DOCUMENT.items() if key is True or key == "on")["workflow_dispatch"]

MANAGED_RUNNER = "${{ needs.plan.outputs.managed_runner }}"
DATABASE_RUNNER = "${{ needs.plan.outputs.database_runner }}"
HEAVY_JOBS = [
    "app-validation",
    "delivery-validation",
    "database-validation",
    "member-browser-validation",
]
PNPM_JOBS = HEAVY_JOBS
INVENTORY = [
    "app-validation",
    "delivery-validation",
    "database-validation",
    "member-browser-validation",
]
PNPM_KEY = "pnpm-v4-${{ runner.arch }}-${{ hashFiles('app-source/pnpm-lock.yaml', 'app-source/package.json', 'app-source/pnpm-workspace.yaml') }}"
NEXT_KEY = "next-v4-refs/heads/develop-${{ runner.arch }}-${{ hashFiles('app-source/pnpm-lock.yaml', 'app-source/apps/web/**') }}"
LAST_SHARD = "(inputs.browser_shards == '4' && matrix.shard == 3) || (inputs.browser_shards == '2' && matrix.shard == 2)"


def steps(job):
    return JOBS[job]["steps"]


def step(job, name):
    return next(item for item in steps(job) if item.get("name") == name)


class WorkflowInventoryTest(unittest.TestCase):
    def test_runner_provider_input_is_allowlisted_and_reaches_the_plan(self):
        provider = DISPATCH["inputs"]["runner_provider"]
        self.assertEqual(provider["type"], "choice")
        self.assertEqual(provider["default"], "avrea")
        self.assertEqual(provider["options"], ["avrea", "blacksmith"])
        plan_step = step("plan", "Compute full-MR validation plan")
        self.assertEqual(plan_step["env"]["RUNNER_PROVIDER"], "${{ inputs.runner_provider }}")
        self.assertEqual(plan_step["env"]["RUN_BROWSER"], "${{ inputs.run_browser }}")
        for name in ("managed_runner", "database_runner", "runner_provider", "develop_cache_write",
                     "app_validation", "api_e2e_validation"):
            self.assertIn(name, JOBS["plan"]["outputs"])

    def test_browser_opt_in_defaults_off_and_is_available_to_full_runs(self):
        browser = DISPATCH["inputs"]["run_browser"]
        self.assertEqual(browser["type"], "choice")
        self.assertEqual(browser["default"], "false")
        self.assertEqual(browser["options"], ["false", "true"])

    def test_e2e_lint_and_typecheck_run_in_delivery_validation(self):
        validate = step("delivery-validation", "Validate E2E lint and types")
        self.assertEqual(validate["run"], "pnpm lint:e2e && pnpm typecheck:e2e")

    def test_only_the_heavy_jobs_use_the_managed_runners(self):
        managed = [name for name, job in JOBS.items() if job.get("runs-on") == MANAGED_RUNNER]
        self.assertEqual(managed, ["app-validation", "member-browser-validation"])
        database = [name for name, job in JOBS.items() if job.get("runs-on") == DATABASE_RUNNER]
        self.assertEqual(database, ["database-validation"])
        self.assertEqual(JOBS["delivery-validation"]["runs-on"], "ubuntu-24.04-arm")
        for name in ("plan", "validation-gate", "publish-gitlab-status"):
            self.assertEqual(JOBS[name]["runs-on"], "ubuntu-slim")

    def test_pnpm_cache_is_content_addressed_and_pruned_on_every_miss(self):
        for job in PNPM_JOBS:
            with self.subTest(job=job):
                cache = step(job, "Cache pnpm packages")
                self.assertEqual(cache["id"], "pnpm-cache")
                self.assertEqual(cache["uses"], "actions/cache@5a3ec84eff668545956fd18022155c47e93e2684")
                self.assertEqual(cache["with"]["key"], PNPM_KEY)
                self.assertEqual(cache["with"]["path"], "${{ steps.pnpm-store.outputs.path }}")
                restore_keys = cache["with"]["restore-keys"].splitlines()
                self.assertEqual(restore_keys, [
                    "pnpm-v4-${{ runner.arch }}-",
                    "pnpm-v3-refs/heads/develop-${{ runner.arch }}-",
                ])
                prune = step(job, "Prune unreferenced pnpm store entries on cache miss")
                self.assertEqual(prune["if"], "steps.pnpm-cache.outputs.cache-hit != 'true'")
                self.assertEqual(prune["run"], "pnpm store prune")
                names = [item.get("name") for item in steps(job)]
                self.assertLess(names.index("Install pinned dependencies"), names.index(prune["name"]))

    def test_next_cache_writes_only_on_develop_and_reads_elsewhere(self):
        writer = step("app-validation", "Cache Next.js build data (develop write)")
        self.assertEqual(writer["if"],
                         "needs.plan.outputs.web_validation == 'true' && needs.plan.outputs.develop_cache_write == 'true'")
        self.assertEqual(writer["uses"], "actions/cache@5a3ec84eff668545956fd18022155c47e93e2684")
        self.assertEqual(writer["with"]["key"], NEXT_KEY)
        reader = step("app-validation", "Restore Next.js build data (read-only)")
        self.assertEqual(reader["if"],
                         "needs.plan.outputs.web_validation == 'true' && needs.plan.outputs.develop_cache_write != 'true'")
        self.assertEqual(reader["uses"], "actions/cache/restore@5a3ec84eff668545956fd18022155c47e93e2684")
        self.assertEqual(reader["with"]["key"], NEXT_KEY)
        for item in (writer, reader):
            self.assertEqual(item["with"]["restore-keys"].splitlines(), [
                "next-v4-refs/heads/develop-${{ runner.arch }}-",
                "next-v3-refs/heads/develop-${{ runner.arch }}-",
            ])
        writes = [name for name, job in JOBS.items()
                  for item in job["steps"] if item.get("uses") == "actions/cache@5a3ec84eff668545956fd18022155c47e93e2684"
                  and ".next/cache" in str(item.get("with", {}).get("path", ""))]
        self.assertEqual(writes, ["app-validation"])

    def test_consolidated_jobs_keep_conditional_stages_and_single_browser_artifact(self):
        app = JOBS["app-validation"]
        self.assertEqual(app["if"], "needs.plan.outputs.app_validation == 'true'")
        self.assertEqual(step("app-validation", "Validate web")["if"],
                         "needs.plan.outputs.web_validation == 'true'")
        self.assertEqual(step("app-validation", "Validate API units and build")["if"],
                         "needs.plan.outputs.api_unit_validation == 'true'")
        package = step("app-validation", "Package browser build")
        self.assertEqual(package["if"], "needs.plan.outputs.member_browser_validation == 'true'")
        self.assertIn("apps/web/.next", package["run"])
        self.assertIn("apps/api/dist", package["run"])
        self.assertIn("--exclude=apps/web/.next/cache", package["run"])
        self.assertIn("sha256sum output.tar.gz > output.sha256", package["run"])
        upload = step("app-validation", "Upload browser build")
        self.assertEqual(upload["if"], "needs.plan.outputs.member_browser_validation == 'true'")
        self.assertEqual(upload["with"]["name"], "browser-build-${{ github.run_attempt }}")
        self.assertEqual(upload["with"]["retention-days"], 1)
        database = JOBS["database-validation"]
        self.assertEqual(step("database-validation", "Validate disposable PostgreSQL")["if"],
                         "needs.plan.outputs.database_validation == 'true'")
        self.assertEqual(step("database-validation", "Upload PostgreSQL acceptance log")["if"],
                         "always() && needs.plan.outputs.database_validation == 'true'")
        self.assertEqual(step("database-validation", "Generate and verify candidate catalogs")["if"],
                         "needs.plan.outputs.candidate_catalog == 'true'")
        self.assertEqual(step("database-validation", "Upload candidate catalogs")["if"],
                         "needs.plan.outputs.candidate_catalog == 'true'")
        for job in ("app-validation", "database-validation"):
            report = step(job, "Report container memory and OOM counters")
            self.assertEqual(report["if"], "always()")
        self.assertEqual(JOBS["member-browser-validation"]["needs"], ["plan", "app-validation"])
        download = step("member-browser-validation", "Download this run's build outputs")
        self.assertEqual(download["with"]["name"], "browser-build-${{ github.run_attempt }}")
        restore = step("member-browser-validation", "Restore and verify this run's build outputs")
        self.assertIn("browser-build/source-sha", restore["run"])
        self.assertIn("sha256sum --check output.sha256", restore["run"])
        self.assertIn("tar -xzf browser-build/output.tar.gz -C app-source", restore["run"])

    def test_api_http_validation_runs_inside_delivery_validation(self):
        self.assertNotIn("api-e2e-validation", JOBS)
        self.assertEqual(JOBS["delivery-validation"]["if"], "needs.plan.outputs.delivery_validation == 'true'")
        http = step("delivery-validation", "Validate API HTTP")
        self.assertEqual(http["if"], "needs.plan.outputs.api_e2e_validation == 'true'")
        self.assertEqual(http["run"], "pnpm test:e2e:api")
        names = [item.get("name") for item in steps("delivery-validation")]
        self.assertLess(names.index("Validate delivery scripts and migration history"), names.index("Validate API HTTP"))

    def test_gate_and_publisher_agree_on_the_exact_job_inventory(self):
        self.assertEqual(JOBS["validation-gate"]["needs"], ["plan", *INVENTORY])
        self.assertEqual(JOBS["publish-gitlab-status"]["needs"], ["plan", "validation-gate"])
        script = "import { gateJobs } from './scripts/check-job-policy.mjs'; console.log(JSON.stringify(gateJobs));"
        result = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT,
                                capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(result.stdout), ["plan", *INVENTORY])
        gate = step("validation-gate", "Require the authorized outcome of every validation job")
        self.assertIn("checkJobPolicy(", gate["run"])
        self.assertIn("const policy = { plan: true, ...JSON.parse(process.env.PLAN) };", gate["run"])

    def test_the_last_shard_owns_e2e_lint_typecheck_and_the_auth_api_smoke(self):
        journey = step("member-browser-validation", "Validate the Member browser journey")
        self.assertIn(
            'if [[ ("$SHARD_TOTAL" == 4 && "$SHARD" == 3) || ("$SHARD_TOTAL" == 2 && "$SHARD" == 2) ]]; then',
            journey["run"])
        self.assertIn("pnpm lint:e2e", journey["run"])
        self.assertIn("pnpm typecheck:e2e", journey["run"])
        for name in ("Run required Auth and API smoke", "Upload the privacy-safe Auth and API smoke receipt"):
            self.assertEqual(step("member-browser-validation", name)["if"], LAST_SHARD)
        receipt = step("member-browser-validation", "Prepare the privacy-safe browser receipt")
        self.assertIn('if [[ "$SHARD" == 1 ]]; then', receipt["run"])
        self.assertEqual(receipt["run"].count("/tmp/browser-inventory/inventory.json"), 1)
        verify = step("validation-gate", "Verify every Member browser test passed exactly once")
        self.assertIn("member-browser-shard-1/expected-ids.json", verify["run"])

    def test_plan_uploads_trusted_policy_and_republisher_stays_isolated(self):
        plan_step = step("plan", "Compute full-MR validation plan")
        self.assertEqual(plan_step["env"]["PLAN_POLICY_FILE"], "/tmp/plan-policy.json")
        upload = step("plan", "Upload trusted validation plan")
        self.assertEqual(upload["uses"], "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02")
        self.assertEqual(upload["with"]["name"], "plan-policy-${{ github.run_attempt }}")
        self.assertEqual(upload["with"]["path"], "/tmp/plan-policy.json")
        self.assertEqual(upload["with"]["if-no-files-found"], "error")

        repub_path = ROOT / ".github/workflows/publish-verified-status.yml"
        repub_doc = yaml.safe_load(repub_path.read_text())
        repub_dispatch = next(value for key, value in repub_doc.items() if key is True or key == "on")["workflow_dispatch"]
        self.assertEqual(set(repub_dispatch["inputs"]), {"run_id", "merge_request_iid"})
        repub_job = repub_doc["jobs"]["publish-verified-status"]
        self.assertEqual(repub_job["runs-on"], "ubuntu-slim")
        self.assertEqual(repub_job["environment"], "gitlab-status-publisher")
        self.assertEqual(repub_job["permissions"], {"actions": "read", "contents": "read"})
        self.assertIn("github.ref == 'refs/heads/main'", repub_job["if"])
        self.assertIn("vars.GITLAB_STATUS_CUTOVER == 'enabled'", repub_job["if"])
        download = next(item for item in repub_job["steps"] if item.get("name") == "Download trusted validation plan")
        self.assertEqual(download["uses"], "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093")
        self.assertEqual(download["with"]["name"], "plan-policy-1")
        self.assertEqual(download["with"]["run-id"], "${{ inputs.run_id }}")


if __name__ == "__main__":
    unittest.main()
