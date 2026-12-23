# Contributing to Sechura Work

Sechura follows the [Foxden contribution guide](../../CONTRIBUTING.md).
Report security issues through the channels in [SECURITY.md](SECURITY.md).

## Development

Use Node.js 26 and the pnpm version pinned in the shared package. From
the repository root, install both packages and run the fast checks.

```bash
scripts/bootstrap.sh sechura
scripts/verify.sh sechura
cd products/sechura
```

From here on, run commands in the Sechura directory.

To run the application locally, follow [the source trial](README.md#try-it-from-source).
For a native development process, point `DATABASE_URL` at the `wl_app`
role of an isolated development database and `PORTAL_DATABASE_URL` at
`wl_portal`. Set `BASE_URL` and `APP_SECRET`. Run `npm run dev` and
`npm run worker` in separate shells with the same environment and
storage directory. Only the worker needs `RENDERER_URL` for PDF jobs.

## Database tests

Use a disposable PostgreSQL 19 database. The test harness resets its tables
and creates separate roles for the app, the portal and schema changes.
Keep it isolated from development and live databases. Start from a shell
without any existing database overrides. The default scratch instance
uses port 54340. If the port is taken, use the CI script below.

```bash
npm run db:test
npm run test:integration
npm run db:test:down
```

For the CI equivalent, run `bash scripts/test-ci.sh`. It starts a disposable
database on its own port, applies migrations twice and removes its
container on exit.

Keep historical migrations intact. Add a new migration for any schema
change so existing workspaces can upgrade.
