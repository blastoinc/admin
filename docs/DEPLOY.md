# Deploy page

The **Actions** page of this repository deploys every backend of Blasto Inc. Open one of these workflows, choose **Run workflow** and check the backends to release. They start only by hand, update the Workers of Blasto Inc and never touch customer installations.

| Workflow | What it releases |
| --- | --- |
| **Deploy to dev** | The commit at the top of `main` of each checked backend |
| **Deploy to production** | The commit that dev is running |

The website has no dev site. **Deploy to dev** says so and deploys nothing for it. **Deploy to production** starts the website's own workflow, which tests the top of `main`, publishes it and compares the live pages.

## Order

| Backend | Needs | Why |
| --- | --- | --- |
| Core Safety, Admin | Nothing first | Admin signs in through Core, but goes first because Core needs its licenses |
| Core | Core Safety, Admin | Every request arrives through Core Safety. Admin answers license checks and invites |
| Vibe, Command Center | Core Safety, Admin, Core | Sign-in and licenses |
| Bots | Core Safety, Admin, Core, Vibe | Sign-in, licenses and work handed to Vibe |
| Pulse | Core Safety, Admin, Core, Vibe | Sign-in, licenses and projects handed to Vibe |
| Website | Admin | Waitlist, invites and licenses |

Checked backends deploy in this order, and those that do not need each other run side by side. If one fails, the ones that need it are held back and the rest continue. Backends that are already live by then stay live.

The first job checks everything before anything is live. It stops and lists all problems if a check is not green, if Worker configuration or migrations changed, or if a needed backend is behind and not checked. In that last case, check it too, or check **Deploy without them**.

[deploy.yml](../.github/workflows/deploy.yml) holds the jobs. They run [release.mjs](../.claude/skills/release-web/scripts/release.mjs) from the `release-web` skill, which uploads the bundle that CI built for the exact commit and keeps every live binding, variable and secret. It compares health before and after, and puts the previous version of that backend back if the answers differ.

## Set up once

Save two repository secrets here in `admin`, under **Settings > Secrets and variables > Actions**. The other repositories need nothing new.

1. `CLOUDFLARE_API_TOKEN`: a Cloudflare API token that can edit Workers scripts in the Blasto account.
2. `DEPLOY_GITHUB_TOKEN`: a fine-grained personal access token with `blastoinc` as resource owner. Select the repositories `core`, `vibe`, `bots`, `pulse`, `command-center` and `website`. Give it **Contents: Read-only** and **Actions: Read and write**. Actions needs write access only to start the website's workflow. Renew the token before it expires.

Admin and Core Safety deploy without the second one.

Production uses the GitHub environment `production`. Approval by a second click needs GitHub Enterprise for private repositories. Without it, the workflow starts at once and the requirement that dev runs the same commit is the safeguard.

## Changed configuration or migrations

Apply what the listed files need to the live Worker first. Then start the workflow again and name those backends in the field for changed configuration. New Durable Object migrations cannot be released this way.

## Undo a release

The summary of each run shows the version ID that was live before. Start the same workflow again, check only that backend and paste the version ID. This restores the code and settings of that version, not the data. For the website, revert the change on `main` and publish again.
