# Fennec

Fennec is Foxden's CRM: leads, contacts and companies, opportunities through a pipeline, quotes and agreements, and the sales numbers. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Fennec in the docs](../../docs/portal/apps/fennec/index.md): what it is, how to start and its guides.
- [Running Fennec](../../docs/portal/self-host/running-fennec.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/fennec.md) and [its agent tools](../../docs/portal/reference/agent-tools/fennec.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh crm   # installs Fennec and packages/shared
scripts/verify.sh crm      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
