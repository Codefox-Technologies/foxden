# Swift Growth

Swift is Foxden's marketing app. Use it to collect sign-ups, write email
campaigns and journeys, publish pages and posts, run outreach, ask for
reviews and see what happened afterwards. Swift's product ID, installation
directory name, host prefix and tool prefix use `growth`.

## Start a campaign

1. A manager adds a mail service under **Settings → Sending** and checks
   the domain and the sender there. A new installation
   sends nothing. The suite's own mail settings and Swift's saved campaign
   services have separate controls.
2. Add a subscription topic in **People → Topics**. Add contacts who
   agreed to hear from you, or import a list with its source. Check topic
   subscriptions and the do-not-mail list before selecting the audience.
3. Choose **Emails → New email**. Write the message and preview it.
   Include fallbacks for missing merge fields. Under **Who gets it**, choose
   the topic and optional segment. Review who will and will not receive it.
4. Resolve anything the email's page says stops it going. In a live
   workspace a test to yourself sends real mail. In a development
   environment use the practice routes described in [Running Swift](../../docs/portal/self-host/running-swift.md).
5. A manager can send or schedule the finished campaign. Watch its page
   for bounces and complaints. If Swift pauses a send, inspect the reason
   and fix the list or service before resuming.

See [the first campaign walkthrough](../../docs/portal/apps/swift/get-started.md),
[team setup](../../docs/portal/apps/swift/set-up-for-your-team.md) and
[all Swift guides](../../docs/portal/apps/swift/index.md).

## Review assistant requests

Connect an assistant through the Foxden gateway in Admin. Start with
`growth_whoami` and `growth_get_audience_summary`. **Waiting for you**
or `growth_list_waiting` lists work awaiting a person. Swift has no general
REST API. Other systems can receive signed webhooks, set
up under **Settings → Connections**.

The hold is on by default. It covers requests by agents and tool calls
from personal assistants, including a manager's. A person with the required
access reviews the exact version on its page before it can go out. If
that version changes, review it again. A permitted pause, cancellation
or takedown takes effect immediately. Only a manager in **Settings →
Privacy** can turn the hold off. See [the hold](../../docs/portal/apps/swift/the-hold.md)
and [Swift's agent tools](../../docs/portal/connect/swift-agent-tools.md).

## Run Swift

Use a Foxden CLI and registry that include Swift. Select Swift during
`foxden init`. The [deployment stack](docker-compose.deploy.yml) runs
the app, a background worker, one campaign sender and a migration job.
Keep one sender to maintain the configured sending pace. The database
can be dedicated or use the server's shared PostgreSQL. See [the environment
template](.env.example) for settings.

- **Standalone**. On a fresh installation use the private setup link
  containing `GROWTH_SETUP_TOKEN` to create the first manager at `/setup`.
  Once an account exists, use `/login`.
- **With Admin**. Register the explicit `GROWTH_ORIGIN` and grant access in
  Admin. Set `CODEFOX_AUTH_ISSUER` for central sign-in. On a fresh install
  the person named by `SEED_OWNER_EMAIL` signs in through Admin. The
  origin and feed secret connect profiles and access decisions. To
  manage staff centrally, set `PEOPLE_MANAGED_BY=admin` with central
  sign-in and `ACCESS_ENFORCEMENT=enforce`.
- **Product links**. Fennec can supply contacts, Pampas can deliver form
  responses, Cape and Culpeo can handle outreach steps and Vulpes can
  keep files. Each link needs its own configuration. To show
  [Sechura Work](../sechura/README.md) in the suite, supply its explicit
  `SECHURA_ORIGIN`. The switcher opens the work app. It does not copy
  a campaign to a work board or subscribe people from a record.

Check `GET /api/health`, then confirm the worker and sender are running.
Use **Admin → Server → Products** for connected updates or **Settings →
Server → Updates** on an independent installation with an updater.
Preview the CLI operation with `foxden update --product growth --dry-run`.

Back up both the database and `growth-data`. Check the schedule with
`foxden backup --schedule` and test recovery with
`foxden backup --verify --product growth`. Back up linked Vulpes files
separately. Keep `APP_SECRET` and any `APP_SECRET_PREVIOUS` values safe
for recovery. Already delivered unsubscribe and preference links rely on
those signing keys. After a restore check sign-in, an existing image,
the sender and the delivery report address before resuming campaigns.
See [Running Swift](../../docs/portal/self-host/running-swift.md) and
[the suite backup guide](../../docs/portal/self-host/backup.md).

## Develop and test

From the repository root, run the following commands.

```bash
scripts/bootstrap.sh growth
scripts/verify.sh growth
```

Read [the product rules and practice routes](AGENTS.md) before testing
outbound work. Use only practice services for demos and tests. Leave
practice switches out of the deployment environment. See also
[development setup](../../docs/portal/contribute/development-setup.md)
and [the contribution workflow](../../docs/portal/contribute/make-a-change.md).

Licensed under the [Apache License 2.0](LICENSE).
