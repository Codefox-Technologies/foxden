# Library

Library is Foxden's documents, pages and files: write and share pages, keep files with their versions, and the store where the other apps file their documents. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Library in the docs](../../docs/portal/apps/library/index.md): what it is, how to start and its guides.
- [Running Library](../../docs/portal/self-host/running-library.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/library.md) and [its agent tools](../../docs/portal/reference/agent-tools/library.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh library   # installs Library and packages/shared
scripts/verify.sh library      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
