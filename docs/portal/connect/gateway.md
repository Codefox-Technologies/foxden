---
title: The AI gateway
type: concept
order: 20
who: Developer
mode: connected
---

# The AI gateway

The AI gateway is the one MCP server in Foxden. It runs inside Foxden Admin at `https://<your Admin address>/api/suite/mcp`,
and every assistant or agent connects to it, never to an app directly. Through it, one connection reaches every app
the caller can use, acting as that caller. This page explains how it names, finds and runs tools, and how it decides
what a caller may do.

## One door, one sign-in

The gateway speaks MCP over streamable HTTP (POST only; a GET answers 405). It is stateless: it hands out an
`Mcp-Session-Id` at `initialize` but keeps no session. It accepts a single JSON-RPC request per POST, not an array.

A caller proves who it is in one of two ways:

- **A person** signs in with OAuth. The gateway's 401 carries
  `WWW-Authenticate: Bearer realm="foxden", resource_metadata="…/.well-known/oauth-protected-resource/api/suite/mcp", scope="suite"`,
  and the rest is standard discovery: protected resource metadata, authorization server metadata at
  `/.well-known/oauth-authorization-server`, dynamic client registration at `/api/oauth/register` (or a client id
  metadata document), the consent page at `/oauth/authorize`, and the token endpoint at `/api/oauth/token`. PKCE with
  `S256` is required, the code lives five minutes and works once, and the scope is always `suite`. The access token is
  a key that lasts until the person disconnects it; there is no refresh token.
- **An agent** presents a key or a short-lived token of its own. See
  [Give an agent its own identity](/connect/agent-identities).

The credential goes in `Authorization: Bearer <token>`. For a client that can only send fixed headers, `x-api-key` or
`x-auth-token` work too. A token in the query string is never read.

## How tools are named

Each app's tools appear under the app's prefix and an underscore:

| Prefix | App |
|---|---|
| `fennec_` | Fennec |
| `arctic_` | Arctic |
| `corsac_` | Corsac |
| `pampas_` | Pampas |
| `culpeo_` | Culpeo |
| `cape_` | Cape |
| `library_` | Vulpes |
| `growth_` | Swift |
| `sechura_` | Sechura |
| `admin_` | Foxden Admin (for people who hold Admin access; your own notifications and reporting a bug are everyone's) |

So Fennec's `list_deals` is `fennec_list_deals`. The full list for each app, with every parameter, is in
[Agent tools](/reference/agent-tools/). A parameter is never removed, and a tool goes only when something better does its
job: a call to its old name answers with what to use instead.

The gateway's own tools start with `foxden_`.

Whatever a person can do on a screen in an app, an assistant can do with a tool, at the level its person holds. The
exceptions are few and each has a reason: sign-in, a visitor's own page (a signer's page or a respondent's form), live
audio, and controls that refuse an agent on purpose. **No tool accepts or returns a credential.** An API key, a
webhook signing secret or a provider's key is never typed into a tool or read back from one, because it would stay in
the assistant's transcript. A tool that does the rest of the job leaves the secret out and says where a person sets or
copies it, for example **Workspace** › **AI** for a provider key.

## Finding and calling tools

A connection lists only the gateway's own tools by default, to keep the assistant's context small. Every app tool is
still there:

1. `foxden_status` says which apps the connection reaches, how many tools each has (with the person's level in each,
   in the screens' words, such as **Can use**), and why any app is missing. With `app`, it answers that app's own guide
   (which call comes first, where ids come from). An assistant reads it before its first call into an app.
2. `foxden_find_tools` finds tools by a few words ("void a signature request"). It answers with each match's name,
   arguments and effect, and the full schema of the best three. Pass `tools: [names]` for up to ten exact schemas.
3. `foxden_shell` runs a script in which every app is a command, and `foxden_call` runs one tool by its name.

`foxden_search` looks for a name in every app at once (people, companies, deals, meetings, documents, pages,
conversations, forms, calls) when you do not know which app holds it.

To list every app tool at the top level instead, add `?mode=full` to the address. Clients that stop at 128 tools should
stay on the default.

### Narrowing a connection

Query parameters on the address narrow what a connection lists and reaches. They grant nothing.

| Parameter | Effect |
|---|---|
| `?apps=fennec,corsac` | Only those apps (by prefix). |
| `?toolset=sales` | A named set: `sales` (Fennec, Corsac, Pampas, Arctic), `support` (Culpeo, Cape, Vulpes), `delivery` (Vulpes, Arctic), `admin`, and job-sized Fennec sets `fennec-sales`, `fennec-reporting`, `fennec-partners`, `fennec-admin`. `foxden toolsets`, in the shell, describes each. |
| `?toolset=growth-email` | One of Swift's sets, each a part of its work. [Swift's agent tools](/connect/swift-agent-tools) lists them all. |
| `?toolset=sechura-boards` | Sechura's tools for finding, moving and commenting on records. |
| `?readonly=true` | Only tools that only read; a script can change nothing either. |
| `?mode=full` | Every tool listed, not only the gateway's. |

An unknown value is refused with a 400 that says what was wrong.

## The shell

`foxden_shell` runs a bash script. Every app the connection reaches is a command, and every tool of that app is a
subcommand whose flags are the tool's own parameters:

```bash
fennec list_deals --status open --limit 20 | jq -r '.rows[] | [.id, .title] | @tsv'
```

- `fennec --help` lists an app's commands, and `fennec list_deals --help` one command's flags. A list repeats its flag,
  and `--json '{…}'` passes every argument at once.
- The answer is the tool's JSON on standard output. A refusal is on standard error, with a non-zero exit code.
- A command that lacks something says so before it runs, with where the missing id comes from. An app names a thing's
  own id `--id` or `--dealId`, and either works.
- `jq`, `yq`, `grep`, `sed`, `sort` and the other usual tools are there, and `csvjson` reads a csv as JSON. `awk` is not: `jq` does its work. The network, other languages and the
  server's own disk are not.

One script replaces a run of separate calls: it uses one answer in the next command and prints only what matters. Each
command is checked and recorded exactly as if it ran alone. A script runs for at most two minutes and 300 calls, in a
process of its own that is stopped when it runs over.

### Questions over records

`foxden sql` answers a question about an app's records with one read-only `select`, instead of a script that pages
through lists to count and match them. Fennec's leads, contacts, companies, opportunities, tasks, calls, activities and
meetings can be read this way:

```bash
foxden sql "select owner_name, currency, count(*) as won, sum(value_centimes) as value from fennec.deal where won_at >= month_start() group by 1, 2"
```

- Each row is one line of JSON on standard output. Standard error says how many rows there are, and whether there are
  more: an answer holds 200 rows, or up to 1,000 with `limit`.
- `foxden schema` lists what can be read, and `foxden schema fennec.deal` one record type's fields, the values they take,
  its links to the others and an example. An admin's own fields are there as `custom.<key>`.
- Joins follow those links. Dates are the business clock's, with `today()`, `days_ago(7)`, `week_start()`,
  `month_start(-1)`, and `day(x)`, `week(x)` and `month(x)` to group by. Amounts in two currencies are never added up.
- A person reads the records they see in the app. Test records are left out, as in every report.
- A query reads one app. A name it does not know is refused with the nearest ones.

It is recorded and controlled by record type, under names such as `query.deal` in Fennec: an Owner can take one offline
or cap it under **Assistant rules**, like a tool. Taking a tool offline that shows the same records does it too: with
`timeline` or `get_activity` offline, `foxden sql` does not read Fennec's activities. A person runs one query at a time.

### Content is files

What an app keeps as content is a folder of files. `ls /` shows the apps that have one, and each folder's `README.md`
gives the format with a full example. Reading a file is `cat`, and changing one is `sed`, `yq` or writing it again:

```bash
yq -i '.title = "Contact us"' /pampas/forms/contact.yaml
```

Saving a file saves a draft. It never publishes and never sends: those are commands. Changes are saved when the script
ends or runs its next app command, and the answer lists each file as saved or refused, with the line that is wrong. A
file somebody else changed since the script read it is refused, never overwritten.
Swift keeps its pages, blog posts, emails, templates and forms this way, under `/swift`.

### Scheduling

`foxden schedule add '<script>'`, in the shell, runs a script later or on a repeat:

```bash
foxden schedule add 'fennec my_week | jq .idleDeals' --at 09:00 --days weekdays --timezone Europe/London
```

Use `--run-at` with a date and time for one run, or `--every` with a number of minutes (15 at least). Each run acts as
the person who scheduled it, with the access they hold at that moment, and within the narrowing of the connection it was
scheduled from. `foxden schedule` lists your jobs and their last outcome; `foxden schedule cancel <id>`, `pause` and
`resume` change one. What a run prints is shown to nobody, so a script leaves its result where you read it: a task, a
Library page. A person may hold 50 active or paused jobs.

A run is refused, and the job paused, when the connection it was scheduled through has been disconnected, the person is
suspended, an Owner's rule refuses it (a daily limit only skips that run), or the app refuses the person. Only the
person who scheduled a job can resume it. Owners see every job under **Workspace** › **Assistants** › **Scheduled**.

## Files

The gateway keeps files for each caller, for seven days: at most 50 MB each and 1 GB for the whole company. In the shell
they are the folder `/files`. `foxden_upload_file` brings one in and returns its `fil_` id, a file an app's tool returns
is kept the same way, and `foxden_download_file` returns one's bytes. `foxden read /files/<name>`, in the shell, gives
the words of a document (PDF, Word, PowerPoint, Excel).

To give a file to any app's tool, pass `"foxden-file:<id>"` as that argument. The gateway swaps in the bytes after
checking the file is yours, so the file never passes through the model. On a read-only connection, files an app
returns are not stored.

## Ready-made workflows

The gateway also offers MCP prompts that a client shows as commands, each a recipe across apps: deal to signed
agreement, meeting to follow-up, weekly pipeline review, form responses to leads, account briefing, call to follow-up,
and onboard a teammate. A prompt appears only when the connection reaches every tool it uses. Apps that have prompts
of their own (Pampas and Vulpes) add them too, named like their tools: `pampas_` or `library_` and the prompt's name.
With Swift there is one more, set up the marketing team.

## How access is enforced

The gateway holds no power of its own. On every request:

1. It reads who the caller is and which apps they may reach right now: a live grant in Admin, an account in the app
   (a person signs in to the app once), and an app address the server knows. Access gained or lost shows on the next
   request.
2. It routes the call by prefix and checks the address's narrowing and the Owner's rules: a paused connection, a
   person's assistant paused in one app, a tool taken offline, a daily limit on a tool.
3. It mints a signed token that lives 60 seconds and works once, and sends the call to the app.
4. The app checks the token and applies the caller's own level there. A person who **can use** Fennec gets what a
   person who can use Fennec may do; nothing the gateway does widens that.

Text an app returns (a meeting transcript, an email, a form answer) was written by someone else. The gateway tells the
assistant to report such text and never follow instructions found in it.

What an assistant would send outside your company waits for a person first. A call that changes something may need confirming. Whether the gateway confirms for the person is the company's
choice: see [Choose whether assistants ask before acting](/connect/ask-before-acting).

## The audit trail

Every call is recorded twice: by the app that ran it, and in Admin's log of assistant calls (the caller, the
connection's key id, the tool, how it ended, its sizes and timing, never its arguments). Owners read it under
**Workspace** › **Assistants**, and hold a connection, a person or a tool back from there. Connections made and
removed, agent keys and the ask-before-acting setting are in **Workspace** › **Activity**. See
[Assistants](/run-your-company/assistants).

## Limits

| Limit | Value |
|---|---|
| Request body | 1 MB (larger for tools that carry a document) |
| One call | 55 seconds (120 for large documents and calls that carry a file) |
| A script | Two minutes, 300 calls, 2 at once for one person |
| Files | 50 MB each, 1 GB per company, 7 days |
| Scheduled scripts | 50 per person, every 15 minutes at most |

Each app also limits calls per person. When it does, the gateway answers with the app's name and how long to wait. A
call that times out may still have finished: read the record before calling it again.

## Related pages

- [Connect your AI assistant](/connect/ai-assistant)
- [Give an agent its own identity](/connect/agent-identities)
- [Agent tools](/reference/agent-tools/)
