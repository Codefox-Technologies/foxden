---
title: Sechura's agent tools and API
type: reference
order: 26
who: Developer
mode: both
keywords: sechura, REST API, API key, webhooks, boards
---

# Sechura's agent tools and API

Sechura, the app for projects and work boards, offers 40 tools to AI agents, a REST API for your own
code, and signed webhooks in and out. Whichever door a call comes through, it reads and changes only what its person or
agent can.

## Agent tools

An agent reaches Sechura's tools through the Foxden gateway like every app's ([The AI gateway](/connect/gateway)), under
the prefix `sechura_`: Sechura's `get_record` is `sechura_get_record`. This needs Foxden Admin. Of the 40 tools, 24 only
read and 16 change something.

### Start here

1. `foxden_status` with `app` set to `sechura` gives Sechura's own guide.
2. `sechura_describe_workspace` lists the boards, and for each kind of record its fields, choices, stages and links, all
   by key. Every other tool takes those keys.
3. `sechura_my_assignments` lists the records that name the person, soonest due first. `sechura_search` finds records by
   the words in them.

A record is named by its id or by the short one on screen, such as `JOB-12`. Something the caller cannot see answers
`not_found`, as if it did not exist.

### The tools by job

| Job | Tools |
|---|---|
| See how the workspace is set up | `describe_workspace`, `list_views`, `list_dashboards`, `list_templates`, `list_teams`, `list_client_accounts`, `list_access_rules` |
| Read records | `search`, `my_assignments`, `find_records`, `query_records`, `get_record` |
| Change records | `create_record`, `update_record`, `move_record_stage`, `move_record_board`, `place_record`, `link_records`, `unlink_records`, `comment_on_record`, `archive_record` |
| Follow automations and approvals | `list_automation_runs`, `get_automation_run`, `list_approvals`, `decide_approval` |
| Change how the workspace is set up | `propose_changes`, `propose_rollback`, `apply_proposal`, `get_proposal`, `list_proposals`, `list_revisions` |
| Your own reminders, choices and security | `list_reminders`, `set_reminder`, `cancel_reminder`, `get_preferences`, `set_preference`, `list_my_security_events` |
| Look after the workspace | `get_ai_status`, `list_held_emails`, `list_audit_events` |

`get_ai_status` and `list_audit_events` answer managers only.

### The toolset

A connection can be narrowed to Sechura's everyday work with `?toolset=sechura-boards` on its address. **Work boards**
holds 13 tools: `describe_workspace`, `list_views`, `search`, `my_assignments`, `find_records`, `query_records`,
`get_record`, `create_record`, `update_record`, `move_record_board`, `move_record_stage`, `place_record` and
`comment_on_record`. It is offered once the connection reaches Sechura.

In `foxden_shell` each tool is a command. Sechura keeps no folder of files there: its content is records.

```bash
sechura my_assignments | jq .
```

## What waits for a person

- **A comment a client can read.** A comment is for the team unless `visibility` is `client`. One for a client is not
  posted: it waits in Admin under **Waiting for your OK** for the person the assistant acts for. An Owner can turn this
  off. See [Choose whether assistants ask before acting](/connect/ask-before-acting).
- **Changes to the setup.** `propose_changes` and `propose_rollback` change nothing. A person approves the proposal in
  Sechura under **Settings** › **Changes**. `apply_proposal` then applies what was approved, for a person's own
  connection. An agent identity can never apply one.
- **An email an AI step wrote.** `list_held_emails` shows what is held. A person sends or discards it in the app.
- **Approvals.** `decide_approval` counts only from an agent that the approval policy names as an approver. For everyone
  else, decide in the app.

Some things have no tool, and a person does them in the app: installing a template, choosing what the client portal
shows, client accounts and their contacts, people, API keys, and switching AI on. An agent identity's comments always
stay with the team.

## The REST API

Use the REST API for your own code. It needs no Admin.

### Make a key

1. In Sechura, open **Settings** › **Security**. If it asks, confirm it's you.
2. Under **API keys**, open **New key**.
3. Give it a name, and choose **Read and change records, as you can** or **Read only**.
4. Select **Create a key** and copy it. It is shown once.

A key acts as the person who made it and starts with `swk_`. **Revoke** on the same page stops it. An operator can also
make one on the server, for a person or for an agent, in `/opt/sechura`:

```bash
docker compose exec app npm run mint-api-key -- ada@acme.example "Stock sync" --read
```

### Make a call

Send the key in `Authorization: Bearer`. `x-api-key` and `x-auth-token` work too.

```bash
curl --fail-with-body -H "Authorization: Bearer $SECHURA_API_KEY" https://work.example.com/api/v1/workspace

curl --fail-with-body --get -H "Authorization: Bearer $SECHURA_API_KEY" \
  --data-urlencode "board=site_visits" --data-urlencode "limit=5" \
  https://work.example.com/api/v1/records
```

For the next page, send `nextCursor` back as `cursor` with the same query.

When you may have to send a change twice, give it an `Idempotency-Key` header of your own. Sent again with the same key
within a day, it is done once and gets the first answer. While the first is still under way, the answer is 409. The same
key on a different request answers 422. A request that failed can be sent again with its key.

The operations cover:

| Area | What you can do |
|---|---|
| Workspace, boards and dashboards | Read the workspace, a board's views and the dashboards you can open. |
| Records | Find, query, read, create, update, move, link, unlink, comment on, archive and restore. |
| Documents | List a record's documents, ask for a new one, download the PDF, and read the templates. |
| Deadlines and calendars | Read a record's SLA clocks, the clocks still running, SLA policies, calendars and repeats. |
| Approvals and automations | Read approval policies, and send an email again when Sechura could not tell whether it went. |
| Your own | Reminders and preferences. |

A key cannot make or publish a document template: those two operations answer `forbidden`. An API key does not open the
agent tools, and the gateway's token does not open the REST API.

### Call Sechura's tools through Admin

With Admin, an agent's key also calls any tool above as a plain HTTP request, without MCP. Send the arguments as a JSON
object to `/api/v1/sechura/<tool>` on your Admin address:

```bash
curl --fail-with-body -H "Authorization: Bearer $FOXDEN_AGENT_KEY" -H "Content-Type: application/json" \
  --data '{"record": "JOB-12"}' https://<your Admin address>/api/v1/sechura/get_record
```

- The key is an agent's, which starts with `cfs_` ([Give an agent its own identity](/connect/agent-identities)). A
  person's key is refused here.
- The rules are the gateway's. What would reach someone outside your company answers 202 and waits for an Owner.
- `GET /api/v1/openapi.json?app=sechura`, with the same key, describes every operation the key can reach.
- One agent can make 120 calls a minute, with all its keys together. `Idempotency-Key` works as it does above.

### Limits and errors

| Limit | Value |
|---|---|
| Calls with one key | 120 a minute |
| Calls for one person, their keys and assistants together | 300 a minute |
| Calls with a bad key, from one address | 30 a minute |
| Request body | 1 MB |

Over a limit the answer is 429 with `Retry-After`. An error is a problem document (RFC 9457) with a `code`, such as
`not_found`, `validation` or `forbidden`.

## Webhooks in

Another system can start an automation by calling Sechura. A manager makes the endpoint under **Settings** › **Mail and
webhooks** with **Create endpoint**, and gives the sender its address and secret:

```
POST https://work.example.com/api/inbound/webhooks/<endpoint id>
```

- Sign each call the [Standard Webhooks](https://www.standardwebhooks.com) way, with `webhook-id`, `webhook-timestamp`
  and `webhook-signature`. The time must be within five minutes.
- The body is one JSON object of at most 256 KB.
- Sechura remembers a `webhook-id` for 30 days, so sending the same call again does nothing twice.
- An endpoint takes 600 calls a minute. Every call that fails its check gets the same 401.

## Webhooks out

An automation's webhook step posts JSON to an address you choose, signed the same way. Each address has a key of its own:
a manager copies it with **Reveal key** under **Settings** › **Mail and webhooks**. **Rotate all keys** changes them all.

- A call may arrive more than once. The `id` in the body, `webhook-id` and `Idempotency-Key` are the same each time, so
  use one to drop repeats.
- Answer within 10 seconds. Sechura tries again after a timeout, a 408, 425 or 429, or any 5xx, and does not follow
  redirects.
- The address must be public and HTTPS, unless your operator allows it in `SECHURA_EGRESS_ALLOW`.

An automation can wait for an answer. Call one of your workspace's endpoints with `correlation` at the top of the body,
set to the `correlation` you received, and the run that is waiting for it goes on.

## Events to and from the other apps

With Admin, Sechura sends two events: `sechura.item.done` when an item is finished, and `sechura.item.late` when its due
day has passed and it is not. Both are only for boards open to everyone in the workspace, and never carry the item's
title. To receive them, see [Receive suite events by webhook](/connect/events).

An automation can start from ten events in the other apps:

| App | Events |
|---|---|
| Fennec | `fennec.lead.created`, `fennec.deal.stage_changed`, `fennec.deal.won` |
| Arctic | `arctic.meeting.booked`, `arctic.meeting.moved`, `arctic.meeting.cancelled`, `arctic.meeting.ended` |
| Corsac | `corsac.document.completed` |
| Cape | `cape.call.ended`, `cape.call.wrapped` |

What each one says is in [Events](/reference/events).

## Related pages

- [The AI gateway](/connect/gateway)
- [Connect your AI assistant](/connect/ai-assistant)
- [Sechura for your team](/apps/sechura/)
- [Running Sechura](/self-host/running-sechura)
