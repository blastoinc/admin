# Deploy Blasto Workers

In Admin → Actions, choose **Run workflow** on Admin’s `main` branch. Both workflows are manual and start with **dry_run** checked.

| Workflow | Default ref |
| --- | --- |
| [Deploy ALL or selected repos → DEV (dev.blasto.dev)](../.github/workflows/deploy-all-dev-blasto-dev.yml) | `main` of each selected repository |
| [Deploy ALL or selected repos → PRODUCTION (blasto.dev)](../.github/workflows/deploy-all-prod-blasto-dev.yml) | `main` of each selected repository, provided each backend is running that commit in dev |

**Every repository starts checked.** Clear the boxes for repositories you want to leave out. Select at least one. For API dispatches, explicitly set every unwanted repository to `false` because omitted inputs default to `true`. A single service can use a branch, tag or commit.

If a selected backend’s `main` has moved ahead of dev, production stops before deploying anything. Deploy the new commit to dev first, or enter `dev-current` in **ref** to promote the commit already running in dev. That commit must still be on `main`. Website has no dev site. Dev skips it and production always uses Website’s `main`.

Read the plan and final table. A dry run builds the pinned commits, checks live settings and validates bundles and asset manifests. It makes no Cloudflare writes and never starts website publishing. Uncheck **dry_run** to release. Each run resolves refs again. Both callers share the `deploy` lock. A newer pending run can replace an older pending run.

## Order

| Backend | Needs | Why |
| --- | --- | --- |
| Admin | Nothing first | Admin signs in through Core, but goes first because Core needs its licenses |
| Core | Admin | License checks and invites |
| Vibe, Command Center, Integrations | Admin, Core | Sign-in and licenses |
| Bots | Admin, Core, Vibe | Sign-in, licenses and work handed to Vibe |
| Pulse | Admin, Core, Vibe | Sign-in, licenses and projects handed to Vibe |
| Website | Admin | Waitlist, invites and licenses |

Selected backends deploy in this order, and those that do not need each other run side by side. If one fails, the ones that need it are held back and the rest continue. Backends that are already live by then stay live.

The [shared workflow](../.github/workflows/reusable-deploy-all-repos-cloudflare.yml) checks existing CI runs and pins each commit. If an unselected dependency is behind, include it or explicitly set `skip_order`. The [build action](../.github/actions/build-blasto-worker/action.yml) checks committed Wasm, types or syntax and basic tests. Regenerate stale Wasm with the repository’s Blasto build and commit the output. No separate bundle workflow is needed.

All selected builds must succeed before traffic changes. [release.mjs](../.claude/skills/release-web/scripts/release.mjs) inherits live bindings and runtime settings, checks the new version and switches traffic only if the active deployment is unchanged. It checks expected HTTP responses even for unchanged services. Cloudflare can take a moment to list a new version and can leave out its Durable Object migration tag until it is live, so the script waits for the version and checks the tag after the switch. If verification fails and the new version is still active, it restores the previous version. Command Center includes static assets. Website uses its own build action and production workflow with live verification. The report links that run. A website failure requires manual review.

## Set up once

Save two repository secrets here in `admin`, under **Settings > Secrets and variables > Actions**. The other repositories need nothing new.

1. `CLOUDFLARE_API_TOKEN`: a Cloudflare API token that can edit Workers scripts in the Blasto account.
2. `DEPLOY_GITHUB_TOKEN`: a fine-grained personal access token with `blastoinc` as resource owner. Select the repositories `core`, `vibe`, `bots`, `pulse`, `command-center` and `website`. Give it **Contents: Read-only** and **Actions: Read and write**. Actions needs write access only to start the website's workflow. Renew the token before it expires.

Admin and Integrations use the workflow token for their own checkouts.

Production uses the GitHub environment `production`. Approval by a second click needs GitHub Enterprise for private repositories. Without it, the workflow starts at once and the requirement that dev runs the same commit is the safeguard.

## Changed configuration or migrations

Apply what the listed files need to the live Worker first. Then start the workflow again and name those backends in the field for changed configuration. New Durable Object migrations cannot be released this way.

## Undo a release

The summary of each run shows the version ID that was live before. Start the same workflow again, select only that backend, enter the ID in `version_id` and uncheck `dry_run`. This restores code and settings. Data stays as it is. For the website, revert the change on `main` and publish again.
