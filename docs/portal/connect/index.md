---
title: Connect
type: section
order: 50
who: Everyone
mode: both
---

# Connect

This section lets you connect AI assistants, agents, scripts and your own website to Foxden. Start with the first page
if you want your own assistant to work in the apps; the rest are for developers and the person who runs the server.

## For everyone

- [Connect your AI assistant](/connect/ai-assistant): add Foxden to Claude, ChatGPT, Cursor, Claude Code or another
  assistant, sign in once, and let it work in every app you use, with your access.

## For Owners

- [Choose whether assistants ask before acting](/connect/ask-before-acting): the one setting that decides whether an
  assistant stops to ask you before it deletes, sends or spends.
- [Give an agent its own identity](/connect/agent-identities): an assistant that runs on its own, under its own name,
  with a key of its own instead of a person's.

## For developers

- [The AI gateway](/connect/gateway): the one address every assistant connects to, how tools are named, found and
  called, and how access is checked on every call.
- [Swift's agent tools](/connect/swift-agent-tools): what an assistant can do in Swift, and what waits for a person.
- [Sechura's agent tools](/connect/sechura-agent-tools): what an assistant can do on Sechura's boards.
- [Receive suite events by webhook](/connect/events): get a signed message when a lead is created, a deal moves, a
  meeting ends, a document is signed or a call ends.
- [Use the Corsac API](/connect/corsac-api): send documents for signature, follow them and download the signed copy
  from your own code.
- [Use the Pampas API](/connect/pampas-api): create forms and read their responses from your own code.
- [Embed forms, signing and chat on your site](/connect/embed): a Pampas form, the Corsac signing page and the Culpeo
  chat widget inside your own pages.

## For operators

- [Script the foxden command line](/connect/cli-scripting): JSON output, exit codes and running without questions.

The names and parameters of every app's tools are in [Agent tools](/reference/agent-tools/), the gateway's own
`foxden_` tools in [The AI gateway](/connect/gateway), and the events in [Events](/reference/events).
