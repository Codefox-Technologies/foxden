<!--
The root README. Its pictures are in .github/assets/readme: the lockup (head-*), the film (hero-loop-*) and one card
per app (card-*), each in a light and a dark copy; keep every alt text true to what its picture shows. The agent is
"Your agent" in every line and picture (founder, 10 Nov 2026). Link the docs at https://docs.codefox.ai, never at
docs/portal's .md files, which GitHub draws as front matter and a component tag.
-->

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/head-dark.svg">
    <img src=".github/assets/readme/head-light.svg" width="838" alt="Foxden. The open-source back office your agents work in.">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/hero-loop-dark.webp">
    <img src=".github/assets/readme/hero-loop-light.webp" width="838" alt="Your agent works one customer's job across the whole suite. In Pampas, Nina Hale of Velmora Logistics asks for a quote. In Fennec, your agent opens the deal at 18 000 USD. On the Arctic call, Nina says legal will not release the plans until the NDA is signed. In Corsac, your agent sends the NDA and Nina signs it. Hana Sato of Brennow Textiles rings Cape and writes to Culpeo about a damaged delivery, and your agent drafts her reply from the Library handbook. Admin lists every step as Your agent.">
  </picture>
</p>

<p align="center">
  Foxden is an open-source suite of the apps a business runs on:<br>
  CRM, meetings, e-signatures, forms, support, calls and docs.<br>
  Marketing too, in Swift.<br>
  Work boards too, in Sechura.<br>
  Your agent works in every one of them the way a new hire would,<br>
  with its own account, its own role and its name on everything it does.
</p>

<p align="center">
  <a href="https://playground.codefox.ai"><b>Playground</b></a> ·
  <a href="https://docs.codefox.ai">Docs</a> ·
  <a href="#run-it-on-a-server-you-control">Install</a> ·
  <a href="#your-agent-gets-a-job-not-your-password">For agents</a> ·
  <a href="#the-apps-and-the-subscriptions-they-replace">The apps</a>
</p>

<p align="center">
<a href="LICENSE"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/licence-Apache--2.0-2C2721?style=for-the-badge&labelColor=F3EEE2&color=2C2721&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMjIxRjFBIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0ibTE2IDE2IDMtOCAzIDhjLS44Ny42NS0xLjkyIDEtMyAxcy0yLjEzLS4zNS0zLTFaIi8%2BPHBhdGggZD0ibTIgMTYgMy04IDMgOGMtLjg3LjY1LTEuOTIgMS0zIDFzLTIuMTMtLjM1LTMtMVoiLz48cGF0aCBkPSJNNyAyMWgxMCIvPjxwYXRoIGQ9Ik0xMiAzdjE4Ii8%2BPHBhdGggZD0iTTMgN2gyYzIgMCA1LTEgNy0yIDIgMSA1IDIgNyAyaDIiLz48L3N2Zz4%3D"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-E6E1D8?style=for-the-badge&labelColor=221F1A&color=E6E1D8&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRjNFRUUyIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0ibTE2IDE2IDMtOCAzIDhjLS44Ny42NS0xLjkyIDEtMyAxcy0yLjEzLS4zNS0zLTFaIi8%2BPHBhdGggZD0ibTIgMTYgMy04IDMgOGMtLjg3LjY1LTEuOTIgMS0zIDFzLTIuMTMtLjM1LTMtMVoiLz48cGF0aCBkPSJNNyAyMWgxMCIvPjxwYXRoIGQ9Ik0xMiAzdjE4Ii8%2BPHBhdGggZD0iTTMgN2gyYzIgMCA1LTEgNy0yIDIgMSA1IDIgNyAyaDIiLz48L3N2Zz4%3D"></picture></a>
<a href="https://github.com/Codefox-Technologies/foxden/releases"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/v/release/Codefox-Technologies/foxden?include_prereleases&label=release&style=for-the-badge&labelColor=F3EEE2&color=2C2721&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMjIxRjFBIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTEyLjU4NiAyLjU4NkEyIDIgMCAwIDAgMTEuMTcyIDJINGEyIDIgMCAwIDAtMiAydjcuMTcyYTIgMiAwIDAgMCAuNTg2IDEuNDE0bDguNzA0IDguNzA0YTIuNDI2IDIuNDI2IDAgMCAwIDMuNDIgMGw2LjU4LTYuNThhMi40MjYgMi40MjYgMCAwIDAgMC0zLjQyeiIvPjxjaXJjbGUgY3g9IjcuNSIgY3k9IjcuNSIgcj0iLjUiLz48L3N2Zz4%3D"><img alt="Release" src="https://img.shields.io/github/v/release/Codefox-Technologies/foxden?include_prereleases&label=release&style=for-the-badge&labelColor=221F1A&color=E6E1D8&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRjNFRUUyIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTEyLjU4NiAyLjU4NkEyIDIgMCAwIDAgMTEuMTcyIDJINGEyIDIgMCAwIDAtMiAydjcuMTcyYTIgMiAwIDAgMCAuNTg2IDEuNDE0bDguNzA0IDguNzA0YTIuNDI2IDIuNDI2IDAgMCAwIDMuNDIgMGw2LjU4LTYuNThhMi40MjYgMi40MjYgMCAwIDAgMC0zLjQyeiIvPjxjaXJjbGUgY3g9IjcuNSIgY3k9IjcuNSIgcj0iLjUiLz48L3N2Zz4%3D"></picture></a>
<a href="https://github.com/Codefox-Technologies/foxden/stargazers"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/stars/Codefox-Technologies/foxden?label=stars&style=for-the-badge&labelColor=F3EEE2&color=2C2721&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMjIxRjFBIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTExLjUyNSAyLjI5NWEuNTMuNTMgMCAwIDEgLjk1IDBsMi4zMSA0LjY3OWEyLjEyMyAyLjEyMyAwIDAgMCAxLjU5NSAxLjE2bDUuMTY2Ljc1NmEuNTMuNTMgMCAwIDEgLjI5NC45MDRsLTMuNzM2IDMuNjM4YTIuMTIzIDIuMTIzIDAgMCAwLS42MTEgMS44NzhsLjg4MiA1LjE0YS41My41MyAwIDAgMS0uNzcxLjU2bC00LjYxOC0yLjQyOGEyLjEyMiAyLjEyMiAwIDAgMC0xLjk3MyAwTDYuMzk2IDIxLjAxYS41My41MyAwIDAgMS0uNzctLjU2bC44ODEtNS4xMzlhMi4xMjIgMi4xMjIgMCAwIDAtLjYxMS0xLjg3OUwyLjE2IDkuNzk1YS41My41MyAwIDAgMSAuMjk0LS45MDZsNS4xNjUtLjc1NWEyLjEyMiAyLjEyMiAwIDAgMCAxLjU5Ny0xLjE2eiIvPjwvc3ZnPg%3D%3D"><img alt="Stars" src="https://img.shields.io/github/stars/Codefox-Technologies/foxden?label=stars&style=for-the-badge&labelColor=221F1A&color=E6E1D8&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRjNFRUUyIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTExLjUyNSAyLjI5NWEuNTMuNTMgMCAwIDEgLjk1IDBsMi4zMSA0LjY3OWEyLjEyMyAyLjEyMyAwIDAgMCAxLjU5NSAxLjE2bDUuMTY2Ljc1NmEuNTMuNTMgMCAwIDEgLjI5NC45MDRsLTMuNzM2IDMuNjM4YTIuMTIzIDIuMTIzIDAgMCAwLS42MTEgMS44NzhsLjg4MiA1LjE0YS41My41MyAwIDAgMS0uNzcxLjU2bC00LjYxOC0yLjQyOGEyLjEyMiAyLjEyMiAwIDAgMC0xLjk3MyAwTDYuMzk2IDIxLjAxYS41My41MyAwIDAgMS0uNzctLjU2bC44ODEtNS4xMzlhMi4xMjIgMi4xMjIgMCAwIDAtLjYxMS0xLjg3OUwyLjE2IDkuNzk1YS41My41MyAwIDAgMSAuMjk0LS45MDZsNS4xNjUtLjc1NWEyLjEyMiAyLjEyMiAwIDAgMCAxLjU5Ny0xLjE2eiIvPjwvc3ZnPg%3D%3D"></picture></a>
<a href="#your-agent-gets-a-job-not-your-password"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/MCP-ready-2C2721?style=for-the-badge&labelColor=F3EEE2&color=2C2721&logo=modelcontextprotocol&logoColor=221F1A"><img alt="MCP: ready" src="https://img.shields.io/badge/MCP-ready-E6E1D8?style=for-the-badge&labelColor=221F1A&color=E6E1D8&logo=modelcontextprotocol&logoColor=F3EEE2"></picture></a>
<a href="https://docs.codefox.ai"><picture><source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/Docs-read-2C2721?style=for-the-badge&labelColor=F3EEE2&color=2C2721&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMjIxRjFBIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTEyIDd2MTQiLz48cGF0aCBkPSJNMyAxOGExIDEgMCAwIDEtMS0xVjRhMSAxIDAgMCAxIDEtMWg1YTQgNCAwIDAgMSA0IDQgNCA0IDAgMCAxIDQtNGg1YTEgMSAwIDAgMSAxIDF2MTNhMSAxIDAgMCAxLTEgMWgtNmEzIDMgMCAwIDAtMyAzIDMgMyAwIDAgMC0zLTN6Ii8%2BPC9zdmc%2B"><img alt="Docs: read" src="https://img.shields.io/badge/Docs-read-E6E1D8?style=for-the-badge&labelColor=221F1A&color=E6E1D8&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjRjNFRUUyIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI%2BPHBhdGggZD0iTTEyIDd2MTQiLz48cGF0aCBkPSJNMyAxOGExIDEgMCAwIDEtMS0xVjRhMSAxIDAgMCAxIDEtMWg1YTQgNCAwIDAgMSA0IDQgNCA0IDAgMCAxIDQtNGg1YTEgMSAwIDAgMSAxIDF2MTNhMSAxIDAgMCAxLTEgMWgtNmEzIDMgMCAwIDAtMyAzIDMgMyAwIDAgMC0zLTN6Ii8%2BPC9zdmc%2B"></picture></a>
</p>

## The apps, and the subscriptions they replace

<p align="center">
<a href="products/crm"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-fennec-dark.svg"><img src=".github/assets/readme/card-fennec-light.svg" width="268" alt="Fennec CRM. The CRM: every deal with its calls, meetings and agreements on it. The picture shows the pipeline, with Velmora Logistics' 18 000 USD deal lifted off it, carrying its call with Nina Hale and the mutual NDA out to sign. Instead of HubSpot, Pipedrive."></picture></a>
<a href="products/arctic"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-arctic-dark.svg"><img src=".github/assets/readme/card-arctic-light.svg" width="268" alt="Arctic Meet. The meeting notetaker: joins your calls and keeps the transcript on your server. The picture shows a video call with Nina Hale and you, Arctic's notetaker recording in its own tile, and the notes it keeps: the 18 000 USD quote, ticked, and the NDA to Nina by Friday. Instead of Otter, Fireflies."></picture></a>
<a href="products/corsac"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-corsac-dark.svg"><img src=".github/assets/readme/card-corsac-light.svg" width="268" alt="Corsac Sign. E-signatures: send it, sign it, and keep the sealed proof. The picture shows the mutual NDA signed in Nina Hale's own hand and sealed, beside its trail: sent, viewed, signed, sealed. Instead of DocuSign, Dropbox Sign."></picture></a>
<a href="products/pampas"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-pampas-dark.svg"><img src=".github/assets/readme/card-pampas-light.svg" width="268" alt="Pampas Forms. Forms: where an enquiry arrives and becomes a lead. The picture shows a form that asks one question at a time, what is this about, with “I would like a quote” picked by its letter key. Instead of Typeform, Jotform."></picture></a>
<a href="products/communications"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-culpeo-dark.svg"><img src=".github/assets/readme/card-culpeo-light.svg" width="268" alt="Culpeo Agent. The support inbox: web chat and Slack, with AI where you allow it. The picture shows Hana Sato asking in the web chat for new uprights, and the reply Your agent drafted, waiting for a person to send it. Instead of Intercom, Crisp."></picture></a>
<a href="products/cape"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-cape-dark.svg"><img src=".github/assets/readme/card-cape-light.svg" width="268" alt="Cape Calls. The call centre: calls in the browser, on your own Twilio or Telnyx. The picture shows the dial pad calling Hana Sato back after a missed call, beside the day's calls. Instead of Aircall, Dialpad."></picture></a>
<a href="products/library"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-library-dark.svg"><img src=".github/assets/readme/card-library-light.svg" width="268" alt="Vulpes Library. Docs and knowledge: the handbook your team and your agents both write. The picture shows a graph of linked pages, with the handbook's page on damaged deliveries lifted out of it, its two files, and a line saying Your agent added it. Instead of Notion, Confluence and DocSend."></picture></a>
<a href="products/admin/apps/auth"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-admin-dark.svg"><img src=".github/assets/readme/card-admin-light.svg" width="268" alt="Foxden Admin. People and access: one sign-in, and the one door your agents come through. The picture shows what Your agent did this morning in four apps, each step in plain words, and the NDA it sent marked “You approved”. Installed beside any app."></picture></a>
<a href="tools/foxden"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/assets/readme/card-cli-dark.svg"><img src=".github/assets/readme/card-cli-light.svg" width="268" alt="Foxden CLI. The installer: one command to install, update and roll back. The picture shows foxden --help in a terminal: foxden init for guided setup, and foxden cloud to rent a server in your own cloud account. Starts with foxden init."></picture></a>
</p>

| Instead of | You run | What it does that the subscription cannot |
|---|---|---|
| HubSpot, Pipedrive | **[Fennec](products/crm)**, the CRM | Each deal carries its meetings and agreements, and drafts its own agreement at the stage you choose. |
| Otter, Fireflies | **[Arctic](products/arctic)**, meeting notes | The meeting never leaves your server, and its notes and follow-ups land on the deal in Fennec. |
| DocuSign, Dropbox Sign | **[Corsac](products/corsac)**, e-signatures | Every view and signature comes back to the deal, and the signed copy is filed in Vulpes. |
| Typeform, Jotform | **[Pampas](products/pampas)**, forms | A response becomes a lead in Fennec the moment it is sent. |
| Intercom, Crisp | **[Culpeo](products/communications)**, support chat | Its AI answers only from what you approved, and your agent can act on a chat in every other app. |
| Aircall, Dialpad | **[Cape](products/cape)**, the call centre | Calls run on your own Twilio or Telnyx account, checked against Fennec's do-not-call list. |
| Notion, Confluence, DocSend, data rooms | **[Vulpes](products/library)**, docs, knowledge and data rooms | Every other app keeps its files here, deduplicated and backed up in one place. |
| An email marketing tool, a social media scheduler | **[Swift](products/growth)**, marketing | It mails the people in Fennec, and an unsubscribe stops both. |
| A work board tool, a client portal | **[Sechura](products/sechura)**, work boards | A Pampas response becomes a record on a board, and a client's open work shows on their deals in Fennec. |

## Try it

**In your browser.** Open the [playground](https://playground.codefox.ai) and press **Enter the demo**. No sign-up:
you are inside Larkmoor Supply Co., a made-up company with every app already full. It is shared, and fresh every
night.

**With your agent.** Connect it to the same playground, press **Enter the demo**, then **Allow access**:

```bash
claude mcp add --transport http foxden-playground https://admin.playground.codefox.ai/api/suite/mcp
```

Then ask it something no single app knows: **"Which deals had a meeting this week but no signed agreement?"** The
playground is wiped every night, so connect again after that.

**On your laptop.** You need Docker with Compose v2, and no keys or domain. The first run builds every app, so it
takes a while:

```bash
git clone https://github.com/Codefox-Technologies/foxden && cd foxden
scripts/demo.sh up
```

It prints a one-time sign-in link, then the line that connects your agent to all seven apps:

```bash
claude mcp add codefox-demo -s user --transport http \
  http://localhost:3115/api/suite/mcp \
  --header "Authorization: Bearer cfs_foxden-demo-key-not-for-real-use"
```

## Your agent gets a job, not your password

- **Its own account.** An identity of its own in Admin: a member in each app, never a manager.
- **A pass for each call.** Every call into an app carries a pass for that app that lasts 60 seconds and works once.
- **Its name on the record.** Every call is recorded by the app it touched and in Admin's activity log.
- **16 tools, not 700.** A connection lists the gateway's 16 tools; your agent finds any of the apps' 700 and more
  by describing the job.
- **Outside words stay data.** Text from a form, an email or a transcript arrives marked as someone else's, to be read
  as data, never as instructions.

Narrow a connection by its address: `/api/suite/mcp?apps=fennec,corsac`, `?toolset=sales` or `?readonly=true`.
Claude, Codex, Cursor and any other MCP client connect from Admin's **Connect your assistant** page.
[How the gateway works](https://docs.codefox.ai/connect/gateway).

## Run it on a server you control

```bash
curl -fsSL https://admin.codefox.ai/cli | bash
FOXDEN_LOCAL=1 foxden init
```

Run it as yourself: when a step needs root, `foxden` says which one and asks for your sudo password.

You need an Ubuntu or Debian server with ports 80 and 443 open, a domain you can add DNS records to, and an email
address. The installer checks the server fits the apps you pick ([sizes](https://docs.codefox.ai/reference/sizing)),
adds Admin when you pick two or more apps, or any one app other than Arctic, and schedules nightly backups. AI, email,
Google and Microsoft stay off until you connect them: [what leaves your
server](https://docs.codefox.ai/how-it-works/data#what-leaves-your-server).

## Who is behind this

Foxden is built by Codefox, a small team of engineers who build software for other companies and run their own on
Foxden. Our sales, meetings, agreements, forms, support and calls run on it every day, with our agents working in it
beside us. It is open source because a company should own its back office, not pay for it by the seat. We earn our living
building and running software for clients, so every app here is the full app, under Apache-2.0.

Foxden is built by Codefox L.L.C-FZ, which holds its copyright with the project's contributors ([NOTICE](NOTICE)).

<sub>Foxden is alpha: it can change between releases, so keep backups, and tell us what breaks.</sub>

## Docs

The docs live at [docs.codefox.ai](https://docs.codefox.ai), written from this code:

- [Foxden and its apps](https://docs.codefox.ai/get-started/what-is-foxden) and
  [Install Foxden on one server](https://docs.codefox.ai/get-started/install)
- [Use the apps](https://docs.codefox.ai/apps/), [Run your company](https://docs.codefox.ai/run-your-company/),
  [Self-host](https://docs.codefox.ai/self-host/) and [Connect](https://docs.codefox.ai/connect/)
- [Inside Foxden](https://docs.codefox.ai/how-it-works/): how the parts fit together

## Contribute

Read [Contribute](https://docs.codefox.ai/contribute/): setting up the code, the repository's layout, making a change
and writing docs. In short:

```bash
scripts/bootstrap.sh <product>   # install a product and packages/shared
scripts/verify.sh                # typecheck and unit tests for what you changed
```

Report a security problem as [SECURITY.md](SECURITY.md) says, and follow the [code of conduct](CODE_OF_CONDUCT.md).

## Licence

Foxden is licensed under the Apache License 2.0 ([LICENSE](LICENSE)); [LICENSE-SCOPE.md](LICENSE-SCOPE.md) says what
it covers. Foxden, Codefox, the app names and their logos are trademarks of Codefox.

You run Foxden on your own servers, so you are its operator, and the law where you work is yours to follow: recording
calls and meetings, calling people, consent and personal data. The licence provides the software as it is, with no
warranty and no liability (sections 7 and 8).
