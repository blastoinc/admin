# Deploy buttons

Each backend of Blasto Inc has two workflows on the **Actions** page of its repository. Both start only by hand. They update the Workers of Blasto Inc and never touch customer installations.

| Workflow | What it releases |
| --- | --- |
| **Deploy to dev** | The commit at the top of `main` |
| **Deploy to production** | The commit that dev is running |

Core Safety is public and cannot use private actions, so its buttons are here in Admin: choose **core-safety** under **What to deploy**. The website has only **Deploy to production**, in its own workflow.

The buttons run [release.mjs](../.claude/skills/release-web/scripts/release.mjs) from the `release-web` skill through [this action](../.github/actions/deploy-worker/action.yml). It uploads the bundle that CI built for the exact commit and keeps every live binding, variable and secret. It stops before anything goes live if a check is not green, if Worker configuration or migrations changed, or if a setting would be lost. It compares health before and after, and puts the previous version back if the answers differ.

## Set up once

1. In this repository, open **Settings > Actions > General > Access** and choose **Accessible from repositories in the 'blastoinc' organization**.
2. Create a Cloudflare API token that can edit Workers scripts in the Blasto account.
3. Save it as the repository secret `CLOUDFLARE_API_TOKEN` in `admin`, `core`, `vibe`, `pulse` and `command-center`. GitHub Free does not share organization secrets with private repositories.

The production workflow uses the GitHub environment `production`. Approval by a second click needs GitHub Enterprise for private repositories. Without it, the workflow starts at once and the requirement that dev runs the same commit is the safeguard.

## Changed configuration or migrations

The workflow stops and lists the files. Apply what they need to the live Worker first. Then start it again with **I applied the changed Worker configuration and migrations by hand**. New Durable Object migrations cannot be released this way.

## Undo a release

The summary of each run ends with the version ID that was live before. Start the same workflow again and paste it into the version field. This restores the code and settings of that version, not the data.
