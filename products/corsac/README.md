# Corsac

Corsac is Foxden's e-signatures: send a document, collect signatures in order, and keep a sealed copy anyone can verify. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Corsac in the docs](../../docs/portal/apps/corsac/index.md): what it is, how to start and its guides.
- [Running Corsac](../../docs/portal/self-host/running-corsac.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/corsac.md) and [its agent tools](../../docs/portal/reference/agent-tools/corsac.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh corsac   # installs Corsac and packages/shared
scripts/verify.sh corsac      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
