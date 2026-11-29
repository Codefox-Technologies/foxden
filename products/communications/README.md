# Culpeo

Culpeo is Foxden's support chat: a chat on your website, an inbox for your team, and an agent that can answer from what you teach it. It runs on its own or connected to Foxden Admin, which signs people in and manages them for
every app.

## Use it

- [Culpeo in the docs](../../docs/portal/apps/culpeo/index.md): what it is, how to start and its guides.
- [Running Culpeo](../../docs/portal/self-host/running-culpeo.md): what is specific to it on your own server.
- [Its settings](../../docs/portal/reference/settings/culpeo.md) and [its agent tools](../../docs/portal/reference/agent-tools/culpeo.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh communications   # installs Culpeo and packages/shared
scripts/verify.sh communications      # typecheck and unit tests
```

[Set up a development machine](../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
