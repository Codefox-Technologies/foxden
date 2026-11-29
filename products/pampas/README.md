# Pampas

Pampas is Foxden's forms: build a form, share or embed it, and send each response to your team, your tools or Fennec. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Pampas in the docs](../../docs/portal/apps/pampas/index.md): what it is, how to start and its guides.
- [Running Pampas](../../docs/portal/self-host/running-pampas.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/pampas.md) and [its agent tools](../../docs/portal/reference/agent-tools/pampas.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh pampas   # installs Pampas and packages/shared
scripts/verify.sh pampas      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
