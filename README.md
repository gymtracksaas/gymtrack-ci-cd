> **Legacy CI/CD configuration.** Actions are disabled here. See [GymTrack](https://github.com/gymtracksaas/gymsas) for the application and the GitHub Actions migration. The instructions below describe the previous setup.
>
> Copyright © 2026 GymTrack. [All rights reserved](LICENSE).

# Gymtrack CI on GitHub Actions (Avrea & Blacksmith)

GitLab hosts `trackgym101/gymsas`. This GitHub repository originally owned the Actions workflow. Managed x64 runners (Avrea or Blacksmith, selected by the allowlisted `runner_provider` input) execute the heavy validation jobs. App validation and Member browser validation use the 2-vCPU managed label; database validation uses a 1-vCPU label on Avrea (`avrea-ubuntu-24.04-1-vcpu`) and the 2-vCPU label on Blacksmith. GitHub-hosted `ubuntu-slim` and `ubuntu-24.04-arm` handle planning, delivery/API-HTTP checks, gating, and GitLab status publishing. Application checkout comes directly from GitLab at the requested branch and SHA. Validation uses disposable PostgreSQL and local browser fixtures.

The workflow exposes four validation jobs: `app-validation` combines web checks, API unit/build checks, and optional packaging of one checksummed browser build artifact; `delivery-validation` owns delivery scripts, migration history, and API HTTP; `database-validation` combines disposable PostgreSQL acceptance and candidate catalog verification; and `member-browser-validation` consumes the browser build artifact. The trusted plan still emits the finer-grained flags (`app_validation`, `web_validation`, `api_unit_validation`, `api_e2e_validation`, `candidate_catalog`, and `member_browser_validation`) so each conditional stage runs only when required. Offline load-testing paths (`scripts/perf/`, `tests/performance/`, and `.env.loadtest.example`) skip managed runners; unknown paths still fail closed.

## Pilot

1. Confirm the `EGA-BUILDS` installation includes `gymtrack-ci-cd` and can start the labels behind the `runner_provider` you dispatch: `avrea-ubuntu-24.04-2-vcpu` and `avrea-ubuntu-24.04-1-vcpu` by default, `blacksmith-2vcpu-ubuntu-2604` otherwise. In GitHub Actions, run **Blacksmith smoke test** while that provider is enabled and confirm the runner starts.
2. Add `GITLAB_DEPLOY_USER` and `GITLAB_DEPLOY_TOKEN` as repository Actions secrets, using a GitLab project deploy token with only `read_repository`. The workflow selects the `main` branch for validation. On a GitHub plan that supports private repository environment protection, restrict `gitlab-checkout` to `main`.
3. Run **Gymtrack validation** from the GitHub `main` branch. Set `source_ref` to `refs/heads/develop` and `source_sha` to the current GitLab `develop` tip. Leave `report_status` off. Set `runner_provider` to `blacksmith` while comparing providers; it defaults to `avrea`. Repeat for a feature branch. A push after dispatch can invalidate an older run. Dispatch the current tip in that case.
4. Compare the checkout SHA, individual checks and duration with CircleCI for the same commits. Both runs need web, API unit, API HTTP, delivery and migration history, PostgreSQL, Member browser, and the final gate. Every full run also generates and verifies the candidate catalogs; the trusted plan decides whether the diff additionally requires API HTTP execution inside delivery validation. Compare artifact contents where applicable.

## Shared develop validation

The four-shard route runs E2E lint/typecheck and the discovered Auth and API smoke cases sequentially after Member shard 3 (and after shard 2 in two-shard mode). The gate requires the current attempt’s sanitized receipt and discovery IDs to match exactly, alongside the independent Member shard coverage. The smoke floors are 31 API authorization cases and 16 authentication cases each on Chromium desktop and mobile. New cases are accepted when they appear in discovery and pass in execution. Rerun the whole workflow to refresh smoke evidence on standalone runs; recovery for the CircleCI-bridged route requires a fresh dispatch because the bridge requires `run_attempt == 1`. Run `node --test tests/*.test.mjs` and `python3 -m unittest discover -s tests -v` with PyYAML, Bash and jq installed to exercise the plan, inventory and smoke gate locally.

Coordinate any change to the protected `main` workflow with the GitLab bridge SHA pin in `scripts/ci/github-shared-validation.mjs`. Update the pin to the actual merged GitHub SHA. While the pin and workflow differ, the bridge fails closed. The feature and production CircleCI routes use separate workflows.

## GitLab push delivery and status

Add a GitLab project push webhook to the endpoint below. Use a fine-grained GitHub token scoped to this repository with Actions write access. Keep its value in the GitLab webhook's masked custom header.

```text
https://api.github.com/repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml/dispatches
```

| Header | Value |
| --- | --- |
| Authorization | `Bearer <GitHub Actions dispatch token>` |
| Accept | `application/vnd.github+json` |
| X-GitHub-Api-Version | `2026-03-10` |

Custom webhook template for the parallel run:

```json
{
  "ref": "main",
  "inputs": {
    "source_ref": "{{ref}}",
    "source_sha": "{{after}}",
    "report_status": false
  }
}
```

Enable push events only. Use an isolated feature branch for the delivery test. Branch deletion, reserved delivery branches and stale source SHAs cannot reach a successful validation gate.

After the parallel runs pass, add `GITLAB_STATUS_TOKEN` as a repository Actions secret from a dedicated GitLab identity with API access and permission to post commit statuses on this project. This credential is used only in the GitHub-hosted status jobs. On a plan that supports private repository environment protection, restrict `gitlab-status-publisher` to `main` and store this write credential there instead. Test with `report_status` enabled on an isolated feature branch with an MR. Verify that both running and final statuses attach to the MR's selected current-head pipeline and ref. Test a failing gate and confirm it blocks merging even if Vercel is green. If several GitLab pipelines exist for a SHA, confirm the association explicitly before cutover. GitLab's API can select a different pipeline when there are duplicates.

Once both providers have passed parity and GitLab's merge enforcement is verified, enable status reporting in the webhook template. Update the application repository's evidence command and MR template to reference the Actions run and its exact checkout SHA. Switch off the CircleCI trigger only after those changes are reviewed and the GitLab gate works on a live MR. Keep GitLab's **Pipelines must succeed** setting enabled and skipped pipelines disallowed. For rollback, re-enable the CircleCI trigger before disabling the Blacksmith webhook.

When a full `workflow_dispatch` validation run already passed with `report_status=false` (for example on a Draft MR before DEV SQL application) and the MR is later marked Ready on the exact same SHA, dispatch `.github/workflows/publish-verified-status.yml` with `run_id` and `merge_request_iid`. It runs on `ubuntu-slim` inside `gitlab-status-publisher`, re-verifies the target run's trusted `plan-policy-1` artifact, job inventory, `validation-gate`, and live Ready MR revision, and publishes `Blacksmith / Gymtrack validation` without re-running managed validation jobs.

## References

- [Blacksmith quickstart](https://docs.blacksmith.sh/introduction/quickstart)
- [GitLab project webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)
- [GitHub workflow dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
- [GitLab commit status API](https://docs.gitlab.com/api/commits/#set-commit-pipeline-status)
