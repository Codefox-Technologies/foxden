# Arctic

Arctic is Foxden's meeting notetaker: a bot joins your calls, records and transcribes them, and writes notes you can share with Fennec and Library. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Arctic in the docs](../../docs/portal/apps/arctic/index.md): what it is, how to start and its guides.
- [Running Arctic](../../docs/portal/self-host/running-arctic.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/arctic.md) and [its agent tools](../../docs/portal/reference/agent-tools/arctic.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh arctic   # installs Arctic and packages/shared
scripts/verify.sh arctic      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
