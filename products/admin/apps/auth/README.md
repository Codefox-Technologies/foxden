# Foxden Admin

Foxden Admin is the console of a Foxden server. On its **Workspace** side the Owner manages people and what each can
use in every app, sign-in, the company's name and brand, AI and its cost, and connected AI assistants. On its
**Server** side it updates, restarts and backs up the apps. It is also where people sign in to every app, and where
an AI assistant connects to reach them all through one gateway.

## Use it

- [Run your company](../../../../docs/portal/run-your-company/index.md): the Owner's pages.
- [Foxden Admin, the console](../../../../docs/portal/how-it-works/admin.md): what it is and how the apps connect to it.
- [Connect your AI assistant](../../../../docs/portal/connect/ai-assistant.md), and
  [Running Foxden Admin](../../../../docs/portal/self-host/running-admin.md) on your own server.
- [Its settings](../../../../docs/portal/reference/settings/admin.md) and
  [its agent tools](../../../../docs/portal/reference/agent-tools/admin.md).

## Work on it

From the repository's root:

```bash
scripts/bootstrap.sh admin   # installs Admin and packages/shared
scripts/verify.sh admin      # typecheck and unit tests
```

[Set up a development machine](../../../../docs/portal/contribute/development-setup.md) says how to run it locally, and
[Make a change and open a pull request](../../../../docs/portal/contribute/make-a-change.md) how a change lands.

Licensed under the Apache License 2.0 ([LICENSE](LICENSE)).
