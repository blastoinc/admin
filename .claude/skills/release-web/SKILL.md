---
name: release-web
description: Release the Blasto web backends (core-safety, admin, core, vibe, bots, pulse, command-center and website) to dev and then prod. Use for "/release-web", "release the backends", "deploy to dev and prod" or a release status check. Never builds installers, desktop or mobile apps, or customer images.
argument-hint: "[status | dev | prod] [service...]"
---

# Release the Blasto web backends

Arguments: `$ARGUMENTS`

- Nothing: release every service that is behind `main`, first to dev, then to prod.
- `status`: only report. `dev` or `prod`: only that environment.
- Service names limit the release to those services.

Running this skill authorizes deploying what is on `main`. It does not authorize merging. Never merge a pull request, and never deploy an unmerged branch. List open pull requests only if the user asks why a change is missing.

Do not run `wrangler deploy` or `npm run deploy` for these Workers. The committed Wrangler files are templates. They lack the live databases, sign-in settings and service links, and Core's file has another Worker name. `scripts/release.mjs` changes only the code and keeps every live setting.

The **Deploy to dev** and **Deploy to production** workflows in GitHub Actions run the same script. See [docs/DEPLOY.md](../../../docs/DEPLOY.md).

## Before you start

1. Attach `core`, `vibe`, `bots`, `pulse`, `command-center` and `website` from `blastoinc` with `add_repo` if this session lacks them. They need no clone. `core-safety` is public.
2. Run `node .claude/skills/release-web/scripts/release.mjs status`. If Cloudflare answers with an authentication error, ask for a new token with `request_credential` for `api.cloudflare.com`. It needs to edit Workers scripts in the Blasto account.

## Release

Run every command from the root of the admin repository. Work in this order: core-safety, admin, core, vibe, bots, pulse, command-center, website. Skip services that `status` shows as current.

1. Deploy each service to dev: `release.mjs deploy <service> dev`. In a cloud session, release command-center with the workflow in "Command Center" below, for dev and for prod.
2. Check dev in a browser: `node .claude/skills/release-web/scripts/smoke.cjs core.dev.blasto.dev admin.dev.blasto.dev vibe.dev.blasto.dev bots.dev.blasto.dev pulse.dev.blasto.dev command.dev.blasto.dev`.
3. Deploy to prod only the services that passed: `release.mjs deploy <service> prod`.
4. Run the same browser check without `.dev` in the names, then run `status` again.

Workflows run only by hand, so first run the "Dev stack bundle" workflow on `main` for the service. The script takes the bundle it built for the exact `main` commit. It stops when a check is not green, when Wrangler files or migrations changed, when the bundle has a file it would not upload, when the new version would lose a setting, or when prod would get a commit that dev does not run. After the switch it compares the responses and safe mode with those from before. It rolls back if they differ, unless someone else has deployed since. It refuses Workers that use Hyperdrive, because the CI bundle has no MySQL driver.

When it stops, fix the cause or report it. Use `--config-reviewed` only after you read the changed files and applied what they need. Go on with the other services, but hold back services that depend on a failed one. All of them sign in through core and core-safety.

The browser check needs Playwright. Cloud sessions have it. On a computer, run this once in the admin checkout: `npm install --no-save playwright && npx playwright install chromium`.

## Core Safety

It has no CI bundle. Clone `https://github.com/blastoinc/core-safety` at `main`, and run its checks at the same time after `npm ci`: `npm run check:blasto`, `npm run lint`, `npm run typecheck` and `npm test`. Then build and deploy it:

```sh
npx --yes wrangler@4 deploy --dry-run --outdir "$DIR"   # leave out --minify
rm -f "$DIR"/*.map
release.mjs deploy core-safety dev --bundle "$DIR" --sha FULL_COMMIT
```

Review changes to its `wrangler.toml` by hand, because the script skips the CI and configuration checks here. Screening is paused for testing: the live Workers should have `CORE_SAFETY_MODE=shadow` and `CORE_SAFETY_FAIL_MODE=open`. The script copies the live values forward, so change them on the Worker itself, not in `wrangler.toml`. A plain `wrangler deploy` would restore `enforce`. This is a temporary exception for testing. When testing ends, set the live Workers back to `enforce` and `closed` and remove this paragraph.

## Command Center

Its release includes static files, which Cloudflare accepts only with a short-lived upload token. The proxy of a cloud session replaces that token, so `deploy command-center` fails there and changes nothing. Do not work around the proxy. Release it with the workflows instead, after its dependencies (core-safety, admin and core) are current in the same environment:

```sh
gh api -X POST repos/blastoinc/admin/actions/workflows/deploy-dev.yml/dispatches -f ref=main -F 'inputs[command-center]=true'
gh api 'repos/blastoinc/admin/actions/workflows/deploy-dev.yml/runs?per_page=1' --jq '.workflow_runs[0]|{id,status,conclusion,created_at}'
```

A new run takes a few seconds to appear, so check that `created_at` is later than your start. Repeat the second command until the run is completed. Then check `command.dev.blasto.dev` in a browser and do the same with `deploy-production.yml`, which releases the commit that dev runs.

If a run fails, read the log of the failed job: `gh api repos/blastoinc/admin/actions/runs/RUN_ID/jobs --jq '.jobs[]|{id,name,conclusion}'`, then `gh api repos/blastoinc/admin/actions/jobs/JOB_ID/logs`. If a secret is missing or expired, point the user to "Set up once" in [docs/DEPLOY.md](../../../docs/DEPLOY.md). The log of the deploy job also has the version ID for an undo. To undo from a cloud session, use the workflow as described there.

On a computer with Node 22, `gh`, `unzip` and `CLOUDFLARE_API_TOKEN` set, `release.mjs deploy command-center <dev|prod>` is meant to work too, but it has not completed a release yet.

## Website

`blasto.dev` has no dev Worker. `dev.blasto.dev` is a separate index page. The workflow tests, publishes and compares the live pages with the build. First run it without publishing. When it succeeds, run it again with `true`:

```sh
gh api -X POST repos/blastoinc/website/actions/workflows/deploy.yml/dispatches -f ref=main -F 'inputs[deploy]=false'
gh api 'repos/blastoinc/website/actions/workflows/deploy.yml/runs?per_page=1' --jq '.workflow_runs[0]|{id,status,conclusion,head_sha,created_at}'
```

The website is current when the commit of the last run that published equals `main`. A validation run also shows success, so check that its publish step ran: `gh api repos/blastoinc/website/actions/runs/RUN_ID/jobs --jq '.jobs[].steps[]|{name,conclusion}'`.

## Undo

Each deployment prints its undo command: `release.mjs rollback <service> <dev|prod> <version-id>`. For the website, revert the change on `main` through a pull request and run the workflow again.

## Report

Give a short table with the service, the old and new commit, dev and prod. Say plainly what was already current, what failed and what was not released. Include the undo commands for prod.
