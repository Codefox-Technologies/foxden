# Cape

Cape is Foxden's call centre: agents take and make calls in the browser, team leads run the queues, managers read the reports. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Cape in the docs](../../docs/portal/apps/cape/index.md): what it is, how to start and its guides.
- [Running Cape](../../docs/portal/self-host/running-cape.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/cape.md) and [its agent tools](../../docs/portal/reference/agent-tools/cape.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh cape   # installs Cape and packages/shared
scripts/verify.sh cape      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
