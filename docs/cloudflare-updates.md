# Automatic updates on Cloudflare

[Home](../README.md) · [Initial deployment](cloudflare-worker.md) · [Free-tier costs](cloudflare-costs.md)

Cloudflare Workers Builds can deploy changes to your repository's main branch automatically. The integration is optional and can fit the [Free build allowance](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/) for small projects.

Upstream updates are opt-in. Cloudflare accesses the selected Git repository and deploys to your account; SMS has no update server or access to your Cloudflare credentials.

## 1. Prepare your own repository

If you have not created a fork yet:

1. Open [Shared Memory MCP](https://github.com/Anton4ikk/shared-memory-storage) on GitHub and choose **Fork**; create the fork in your own account.
2. Follow the [initial Cloudflare deployment](cloudflare-worker.md), cloning your own fork instead of the upstream repository.
3. Save your actual Worker name, D1 database ID and R2 bucket name in your fork's `cloudflare/wrangler.toml`, and commit the configuration to your fork's main branch. Check that the dashboard Worker name matches `name` exactly.
4. Database and resource IDs are not credentials, but they identify your resources; a public fork makes them public. If you prefer to keep them private, use your own private copy or deployment configuration rather than a public fork (respect the AGPL license).

**Never commit Worker tokens, Cloudflare API tokens, encryption keys, private notes or backups.** Your existing runtime secrets remain in your Worker; no SMS Bearer token is required by the build system to deploy the code.

If you deployed from a plain clone of upstream, add or set a Git remote for a repository you own and push the configured code there. Do not select the upstream repository in the Cloudflare dashboard unless you control its GitHub integration and deployment configuration.

## 2. Connect your existing Worker

1. Open the [Cloudflare dashboard](https://dash.cloudflare.com/).
2. Select your account → **Workers & Pages → your SMS Worker → Settings → Builds** (called Build in some dashboard views).
3. Select **Connect** and choose GitHub. Authorize the Cloudflare Workers & Pages GitHub App for **Only select repositories**, then select your own SMS repository. Cloudflare's app installation and your GitHub user authorization are separate steps.
4. Enter the following build settings:

| Field | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | `cloudflare` |
| Build command | `npm test` |
| Deploy command | `npx --yes wrangler deploy` |
| Build Environment Variable | `NODE_VERSION = 24` |
| Preview builds | Disabled initially |

Node 24 runs the Worker test suite using built-in SQLite. The repository has no production npm dependencies. If prompted to select a build API token, use Cloudflare's managed build token scoped to this account or an appropriately scoped user token with the permissions required to deploy the Worker and its bindings. It is a different credential from the SMS read/write tokens. Avoid Global API Keys.

Disable non-production previews unless you have separate test resources and tokens. Never direct untrusted branch builds to the production memory.

5. Save the settings and trigger a build (push an approved commit to main, or use the dashboard's build trigger if available).
6. In **Deployments → Build history**, confirm the build and deploy succeeded. Verify the active version, then run the [read-only endpoint checks](cloudflare-worker.md#7-check-that-the-endpoint-works). [Refresh your MCP tool catalogues](connect-agents.md#refresh-mcp-tools-after-a-server-update) when tool definitions change.

Cloudflare manages the build and deployment settings in your account; the Wrangler file describes runtime bindings. Official docs: [connect an existing Worker](https://developers.cloudflare.com/workers/ci-cd/builds/), [build configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/), [GitHub access](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) and [build branches](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/).

## 3. Subscribe to upstream releases and take updates on your terms

Watch the upstream GitHub repository for releases or other desired activity using its **Watch** menu. If upstream changes main, that change does **not** automatically enter your fork. Cloudflare watches the branch you connected, not its upstream counterpart.

To update a fork:

1. Fetch upstream changes into a local branch or create an update PR in your fork.
2. Review code and schema changes first; never discard your deployment-specific Wrangler configuration in a sync.
3. Check release notes for incompatible changes. Compatible additive migrations run automatically after deploy.
4. Merge the reviewed update into your fork's main. Cloudflare Builds then automatically tests and deploys the update.
5. Check the active deployment and tools. Your database and bucket stay the same if their bindings were preserved.

If you own the source repository and connect its main branch directly with valid production bindings, any push to that branch triggers the configured build/deploy. A scheduled upstream-sync workflow could automate fetching changes, but is not included in SMS; if you add one, prefer opening an update PR rather than deploying unreviewed upstream code.

## 4. Automatic database migrations

From Worker 0.4.0, compatible additive D1 upgrades are applied automatically on the first authenticated, valid storage call (for example `stats`) after deployment. Existing databases and fresh databases are both supported. Keep the existing binding IDs and the same deploy command, `npx --yes wrangler deploy`. No separate CLI schema command, build API token with D1 Edit, or external migration service is needed. The Worker uses its own D1 binding.

The Worker maintains a version marker (`sms_schema_migrations`) and applies ordered, idempotent schema statements and markers together in a D1 transaction. Concurrent cold requests are safe; once a binding has been verified in an isolate, warm requests skip the migration check. Existing rows and R2 objects are not rewritten. If migration fails, storage calls fail closed; retry the next valid call and check the owner dashboard for D1 binding, quotas and schema version if the error persists.

Optional manual initialization of a **fresh** database is still supported with `npx wrangler d1 execute sms-db --remote --file=./schema.sql` (use your actual name). Existing installations do not need this step. Do not drop or recreate your database. Incompatible, destructive or large backfill migrations are not covered by this automatic strategy; follow release-specific procedures instead.

After automatic deployment, run the [endpoint checks](cloudflare-worker.md#7-check-that-the-endpoint-works), including `stats`, and [refresh your MCP clients](connect-agents.md#refresh-mcp-tools-after-a-server-update). For new releases with editing/history, see [the history guide](edit-history.md).

## 5. Backup and rollback

- Before a data-changing release, pause writers and record the D1 [Time Travel bookmark](https://developers.cloudflare.com/d1/reference/time-travel/) (Free retention currently seven days). Restoring it overwrites the database and does not restore any R2 object.
- For durable backups, retain all D1 metadata, payloads and index data plus the corresponding private R2 objects. Cloudflare's ordinary [D1 SQL export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) does not support databases with virtual tables such as FTS5. Wrangler 4.159.0+ supports export to an offline SQLite CLI archive: `wrangler d1 export <database-name> --remote --output sms-d1.sql --compatibility sqlite3_cli_only`. [Cloudflare's announcement](https://developers.cloudflare.com/changelog/post/2026-11-12-d1-export-virtual-tables/) notes that this format cannot be imported directly into D1. Preserve R2 separately; the archive alone is not a tested restore procedure. **Do not drop the production search index to obtain an export**; it may contain original extracted text not stored elsewhere. A complete logical backup must separately capture the searchable data as well as the item rows and R2 bytes/keys, and be restored and tested on a disposable deployment. SMS does not yet include a full cloud backup utility. D1 Time Travel alone is not a permanent or cross-service backup.
- Protect your backups and encryption key. Loss of the key makes encrypted entries unrecoverable.
- For code regressions, pause automatic deployments in the dashboard and select a previous compatible Worker version using [Worker rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). Worker rollback does not roll back D1 or R2; do not roll back to a Worker before 0.7.0 against a v4 database or before 0.6.0 after compact revisions have been written. Roll forward to a compatible version or restore a tested complete backup.
- For a bad data migration, first reconcile D1 and R2 before attempting a restore. [Storage Manager](storage-manager.md) deletes R2 originals after atomically detaching D1 metadata, so a D1-only rollback cannot resurrect those R2 objects. Preserve deletion receipts and pending cleanup state in complete backups. Keep the existing database and bucket until recovery is verified.

Disconnect the Git integration if you prefer manual Wrangler deployments. This leaves the Worker and its data in place.

[Back to deployment](cloudflare-worker.md)
