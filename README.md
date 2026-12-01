# Gymtrack CI on Blacksmith

GitLab hosts `trackgym101/gymsas`. This private GitHub repository owns the Actions workflow. Blacksmith executes the validation jobs. Application checkout comes directly from GitLab at the requested branch and SHA. Validation uses disposable PostgreSQL and local browser fixtures.

## Pilot

1. In Blacksmith, confirm the `EGA-BUILDS` installation includes `gymtrack-ci-cd`. In GitHub Actions, run **Blacksmith smoke test** and confirm the runner starts.
2. Add `GITLAB_DEPLOY_USER` and `GITLAB_DEPLOY_TOKEN` as repository Actions secrets, using a GitLab project deploy token with only `read_repository`. The workflow selects the `main` branch for validation. On a GitHub plan that supports private repository environment protection, restrict `gitlab-checkout` to `main`.
3. Run **Gymtrack validation** from the GitHub `main` branch. Set `source_ref` to `refs/heads/develop` and `source_sha` to the current GitLab `develop` tip. Leave `report_status` off. Repeat for a feature branch. A push after dispatch can invalidate an older run. Dispatch the current tip in that case.
4. Compare the checkout SHA, individual checks and duration with CircleCI for the same commits. Both runs need web, API unit, API HTTP, delivery and migration history, PostgreSQL, Member browser, and the final gate. The feature run also needs candidate catalog generation. The protected run must omit it. Compare artifact contents where applicable.

## Shared develop validation

The four-shard route runs the discovered Auth and API smoke cases sequentially after Member shard 3. The gate requires the current attempt’s sanitized receipt and discovery IDs to match exactly, alongside the independent four-shard Member coverage. The smoke floors are 31 API authorization cases and 16 authentication cases each on Chromium desktop and mobile. New cases are accepted when they appear in discovery and pass in execution. Rerun the whole workflow to refresh shard 3 evidence on standalone runs; recovery for the CircleCI-bridged route requires a fresh dispatch because the bridge requires `run_attempt == 1`. Run `python3 -m unittest discover -s tests -v` with PyYAML, Bash and jq installed to exercise the smoke gate locally.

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

After the parallel runs pass, add `GITLAB_STATUS_TOKEN` as a repository Actions secret from a dedicated GitLab identity with API access and permission to post commit statuses on this project. This credential is used only in the GitHub-hosted status jobs. On a plan that supports private repository environment protection, restrict `gitlab-status` to `main` and store this write credential there instead. Test with `report_status` enabled on an isolated feature branch with an MR. Verify that both running and final statuses attach to the MR's selected current-head pipeline and ref. Test a failing gate and confirm it blocks merging even if Vercel is green. If several GitLab pipelines exist for a SHA, confirm the association explicitly before cutover. GitLab's API can select a different pipeline when there are duplicates.

Once both providers have passed parity and GitLab's merge enforcement is verified, enable status reporting in the webhook template. Update the application repository's evidence command and MR template to reference the Actions run and its exact checkout SHA. Switch off the CircleCI trigger only after those changes are reviewed and the GitLab gate works on a live MR. Keep GitLab's **Pipelines must succeed** setting enabled and skipped pipelines disallowed. For rollback, re-enable the CircleCI trigger before disabling the Blacksmith webhook.

## References

- [Blacksmith quickstart](https://docs.blacksmith.sh/introduction/quickstart)
- [GitLab project webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)
- [GitHub workflow dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
- [GitLab commit status API](https://docs.gitlab.com/api/commits/#set-commit-pipeline-status)
