# Security policy

## Reporting a vulnerability

Report security issues in Sechura Work through
**https://www.codefox.ai/security**, the route every Codefox product shares.

Please do not open a public issue, discussion or pull request for a
vulnerability. If the form is unavailable, email **hello@codefox.ai** with
"Security" in the subject. The machine-readable contact is at
https://www.codefox.ai/.well-known/security.txt.

Include the release or build reported by `GET /api/health`, the steps to
reproduce the issue, its impact and whether you or Codefox run the instance.

We ask that you give us a chance to fix the issue before telling anyone else,
test only against instances, accounts and data you own, and avoid degrading
service for others.

## What happens to a report

The form files the report privately in Codefox's internal triage queue, marked
critical, and emails the team. Nothing in that queue is visible to anyone
outside Codefox. A person reads every report and replies to the address you
give.

## Our response commitment

- A person acknowledges your report within three business days.
- Within ten business days we tell you whether we reproduced the issue,
  its severity under CVSS 4.0 and the next steps.
- From the assessment, the times for fixes are 14 days for critical issues,
  30 days for high severity and 90 days for medium severity. Low severity
  fixes go into the next release. If a fix will take longer, we tell you why
  and when.
- A fix ships as a new image and a commit on `main`. A GitHub security
  advisory names affected versions, the fix and you, unless you ask to
  remain unnamed. An automatic updater checks for a newer image hourly.
  Other installations can use the [update procedure](docs/operations.md#update-and-diagnose)
  once the image is available.
- You may publish 90 days after your report or as soon as the fix is
  released, whichever comes first. If we need longer, we ask you, with a
  reason, before the 90 days end.

## Supported versions

Security fixes go into the newest release only before 1.0. Include the
version and build reported by `GET /api/health` with any report. `/api/healthz` remains available for
older clients. A locally built image may lack a commit stamp.

## Access and identities

- One installation serves one organisation. Board membership, record
  rules and field permissions limit access. A manager needs access to a
  private board to read it. An unreadable record is reported as missing.
  A manager can see that activity occurred on a private board without
  seeing the record or its contents.
- Staff sign in through configured providers or email links. With
  `CODEFOX_AUTH_ISSUER` set, Admin handles staff sign-in and the direct
  providers, email links and SCIM close. Managers retain a recovery
  password option. [End existing sessions when switching](docs/operations.md#change-staff-sign-in).
  Sensitive actions may require a fresh interactive sign-in.
- On independent installations, SCIM provisions people and teams.
  A SCIM token cannot assign management access. Keep allowed email
  domains narrow, store tokens securely and revoke unused credentials.
- Personal and agent API keys authenticate REST calls. MCP clients
  connect through Admin. Each gateway request uses a single-use token
  valid for at most 60 seconds. A tool cannot approve configuration or
  manage staff. An agent cannot sign in or apply configuration, and its
  comments stay internal. See [API permissions](docs/mcp-server.md).

## Data leaving the workspace

- The [client portal](docs/client-portal.md) starts off. It uses separate
  client sessions and a database role limited to the portal projection.
  Verify the selected account, board, fields and actions before inviting
  contacts. Review custom domains regularly.
- A public link exposes the selected view to anyone who can open the link.
  Check expiry, password, embedding origins and CSV permissions. A link
  can explicitly allow any embedding site. Revoke obsolete links.
  Treat form submissions and inbound email as untrusted input.
- Verify webhook signatures. Outbound calls are restricted to public
  HTTPS destinations by default. Review exceptions in
  `SECHURA_EGRESS_ALLOW` and `SECHURA_EGRESS_DENY`.
- AI is off until a manager enables it. Requests go through Admin's
  gateway and can reach the model provider configured there. Review
  the destination and feature limits before enabling AI. Review
  automation audiences and any permission to send generated text.
- On a connected installation, files can be stored in Library and
  member bug reports can be routed to Pulse. Review what a report
  contains before submitting it. Use the private channel above for
  vulnerabilities.

## Running it safely

Use the [operator guide](docs/operations.md) for deployment, recovery and
rotation. Keep the following boundaries in place.

- Use one app process behind an HTTPS proxy. Overwrite forwarded client
  addresses and keep URL tokens out of logs. Restrict PostgreSQL to
  the internal network. Keep privileged database credentials out of
  the app and worker.
- Keep the renderer isolated with a read-only filesystem, dropped
  capabilities, the supplied seccomp profile and Chromium's sandbox.
  The box updater has Docker access and must remain private.
- Protect `APP_SECRET`. [Rotate the encrypted values](docs/operations.md#rotate-the-app-secret)
  before starting the services on a new secret. Protect the backup
  passphrase independently. Test recovery of the database, local files
  and linked Library files.
- Review your sessions under **Settings → You → Security**. Managers
  can inspect **Settings → Server → Activity log**. Revoke unused keys,
  webhook credentials and directory tokens.

## Bugs that are not security issues

Use the in-app report option when configured, or open an issue in this
repository without including credentials or private data.
