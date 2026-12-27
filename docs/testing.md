# Tests and pull-request checks

[Project home](../README.md)

Pull requests to `main` and pushes to `main` trigger three [CI jobs](../.github/workflows/ci.yml):

| Check | Job time limit | What it exercises |
| --- | --- | --- |
| Worker and client unit tests | 3 minutes | HTTP routing, access tokens, storage caps, SQLite-backed Worker tests and the local stdio client/encryption |
| Python SQLite and MCP tests | 5 minutes | SQLite persistence, migration, version history and real loopback MCP requests |
| Local Worker upgrade rehearsal | 5 minutes | Actual workerd (Miniflare), persisted local D1/R2, original bytes and history after upgrade, read-only permissions, stale edit rejection, restart and concurrent first-use migrations |

New commits cancel superseded CI runs for the same pull request or branch. The workflow never accesses a Cloudflare account, production database or real bucket, and needs no deployment credentials. The local Worker runs on workerd, not a hosted Cloudflare staging account.

## Run locally

Use Node.js 24 and Python 3.12. From the repository root:

```bash
npm --prefix cloudflare test
npm --prefix client test
python -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest -v test_sms
```

For the real workerd rehearsal:

```bash
npm --prefix cloudflare/integration ci --no-audit --no-fund
cd cloudflare/integration
node --test workerd.test.mjs
```

The pinned Miniflare dependency and npm lockfile are isolated in the integration test folder; the production Worker still has no third-party runtime dependencies. The integration tests seed the exact pre-versioned D1 schema and matching R2 payload, not the current schema. Temporary local persistence is removed after each test, with no user records or keys involved.

## Require checks before merging (optional)

To enforce these checks before merging, require the three job names in GitHub branch rules for `main`. The CI workflow alone does not enforce branch protection. Keep the legacy schema fixture immutable so future schema revisions keep testing upgrades from an existing installation.
