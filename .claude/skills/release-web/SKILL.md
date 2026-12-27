---
name: release-web
description: Release the Blasto web backends (core-safety, admin, core, vibe, bots, pulse, command-center, integrations and website) to dev and then prod. Use for "/release-web", "release the backends", "deploy to dev and prod" or a release status check. Never builds installers, desktop or mobile apps, or customer images.
argument-hint: "[status | dev | prod] [service...]"
---

# Release the Blasto web backends

Arguments: `$ARGUMENTS`

- Nothing: release every service that is behind `main`, first to dev, then to prod.
- `status`: only report. `dev` or `prod`: only that environment.
- Service names limit the release to those services.

Running this skill authorizes deploying what is on `main`. It does not authorize merging. Never merge a pull request, and never deploy an unmerged branch. List open pull requests only if the user asks why a change is missing.

Do not run `wrangler deploy` or `npm run deploy` for these Workers. The committed Wrangler files are templates. They lack the live databases, sign-in settings and service links, and Core's file has another Worker name. `scripts/release.mjs` changes only the code and keeps every live setting.

## Release through Admin Actions

Use **Deploy ALL or selected repos → DEV (dev.blasto.dev)** and then **Deploy ALL or selected repos → PRODUCTION (blasto.dev)**. See [docs/DEPLOY.md](../../../docs/DEPLOY.md). For status alone run `node .claude/skills/release-web/scripts/release.mjs status`. Website publishes separately and has no dev site.

Run from Admin main. All repositories are checked by default. Uncheck everything outside the requested scope. When using the API, set every repository explicitly as in this Command Center example. Start with a dry run. The central workflow builds the selected commits and preserves the live Worker settings. It handles Command Center asset uploads on the runner. Do not start a separate bundle job.

```sh
gh api -X POST repos/blastoinc/admin/actions/workflows/deploy-all-dev-blasto-dev.yml/dispatches -f ref=main \
  -F 'inputs[core-safety]=false' \
  -F 'inputs[admin]=false' \
  -F 'inputs[core]=false' \
  -F 'inputs[vibe]=false' \
  -F 'inputs[bots]=false' \
  -F 'inputs[pulse]=false' \
  -F 'inputs[command-center]=true' \
  -F 'inputs[integrations]=false' \
  -F 'inputs[website]=false' \
  -F 'inputs[dry_run]=true' -F return_run_details=true
gh run watch RUN_ID --repo blastoinc/admin --exit-status
```

Review the plan, then repeat with `inputs[dry_run]=false` for an authorized deployment. Check the summary and live service. For production repeat both steps with `deploy-all-prod-blasto-dev.yml`. Both workflows default to `main`. Production requires each backend commit to be live in dev. Set `inputs[ref]=dev-current` to promote an older dev commit that is still on main. Website uses main and Admin waits for its tests and live page comparison.

If a check fails, inspect `gh run view RUN_ID --repo blastoinc/admin --log-failed`. Hold back dependent services. Use `reviewed` only after reviewing configuration changes and applying required migrations separately. Never use a plain Wrangler deploy.

## Undo

Run the same workflow for one service with its previous version ID in `version_id`. Verify the dry run before clearing `dry_run`. For website, revert the change on main through a pull request and publish again.

## Report

Give a short table with the service, the old and new commit, dev and prod. Say plainly what was already current, what failed and what was not released. Include previous production version IDs.
