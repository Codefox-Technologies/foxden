---
title: Connect your AI assistant
type: task
order: 10
who: Everyone
mode: connected
---

# Connect your AI assistant

This page lets you connect your own AI assistant (Claude, ChatGPT, Cursor, Claude Code and others) to Foxden, so you
can ask it about your meetings, deals, documents and the rest of your work. You need no technical knowledge.

One connection reaches every Foxden app you can use. The assistant acts as you: it sees what you can see and can do
what you can do in each app, nothing more. If you gain access to an app later, the connection reaches it too; if you
lose access, the connection loses it.

## Before you start

- You can sign in to Foxden and you have access to at least one app. If you have none, the page below says **You need
  access to a product before connecting an assistant. Ask your workspace owner.**
- You have an assistant that can add a remote MCP server (sometimes called a connector or a custom tool) and sign in
  to it in the browser. All the assistants named on this page can.

## Open the connection page

1. In any Foxden app, press **Ctrl K** (on a Mac, **⌘ K**) to open the command menu.
2. Type `mcp` and choose **Connect your assistant**. The page opens in Foxden Admin.

You can also open your profile in Admin and choose the **Connections** tab: it is the same page.

The page shows a button for each assistant it knows, and under them a **Connection address** that ends in
`/api/suite/mcp`. Once you are signed in, it also lists the apps your assistant will reach.

## Connect Claude

This works for Claude on the web and the Claude desktop app, which share one account.

1. On the connection page, under **Copy to connect**, select **Claude**. The address is copied.
2. In Claude, open **Customize**, then **Connectors**.
3. Under **Add**, choose **Add custom connector** and paste the address.
4. Sign in to Foxden when Claude opens the sign-in page, then check the approval page and select **Allow access**
   (see [Approve the connection](#approve-the-connection)).

## Connect Cursor, VS Code or Hermes

1. On the connection page, under **Or open in an app**, select **Cursor**, **VS Code** or **Hermes**.
2. Approve the install in the app: in VS Code choose **Install**, in Hermes choose **Confirm**.
3. Sign in and select **Allow access**.

## Connect Codex, OpenClaw or DeepSeek

1. On the connection page, select **Codex**, **OpenClaw** or **DeepSeek**. A setup line is copied.
2. For Codex and OpenClaw, paste the line in a terminal and run it. Its login step opens the sign-in page.
3. For DeepSeek, add the copied lines to the MCP client entry in `cordis.yml`.
4. Sign in and select **Allow access**.

## Connect Windsurf, Cline or Antigravity

1. On the connection page, select **Windsurf**, **Cline** or **Antigravity**. The address is copied.
2. Paste it where the app adds a remote MCP server. The page tells you where after you copy:
   - Windsurf: **Cascade**, **MCP Servers**, **Add Custom Server**.
   - Cline: **MCP Settings**, **Remote Servers**, **Add Server**.
   - Antigravity: in the agent panel, **MCP Servers**, **Manage MCP Servers**, then add it as a remote server.
3. Sign in and select **Allow access**.

## Connect Claude Code

1. Run this in a terminal, with your company's Admin address in place of `admin.example.com`:

   ```bash
   claude mcp add foxden -s user --transport http https://admin.example.com/api/suite/mcp
   ```

2. Start a Claude Code session and run `/mcp`. It asks you to sign in once and remembers it.
3. Sign in and select **Allow access**.

If the person who runs your server has given you the `foxden` command line,
`foxden mcp install --origin https://admin.example.com` does step 1 for you, and adding `--client cursor` (or `codex`,
`claude-desktop`, `opencode`) adds Foxden to that app instead. On the server Admin runs on, `--origin` can be left out.
See [Script the foxden command line](/connect/cli-scripting).

## Connect ChatGPT or another assistant

1. On the connection page, copy the **Connection address**.
2. In your assistant, add a remote MCP server (or custom connector) that signs in with OAuth, and paste the address.
3. Sign in and select **Allow access**.

For an assistant that runs on a website Foxden does not know (ChatGPT is one), the approval page shows a red warning
that it does not recognise the site the connection goes back to. Allow it only if you started the connection from
that service yourself, a moment ago.

## Approve the connection

When you sign in, Admin shows a page headed with your assistant's name and **wants to connect to all your Codefox
apps**. It lists:

- the account the assistant will act as;
- **Reaches**: the apps you have access to;
- **Sends you back to**: where the approval goes, which should be your assistant.

Select **Allow access** to connect, or **Deny** to stop. If the page shows the wrong account, select **Use a different
account**. Only allow a connection you started yourself, a moment ago.

## Ask it about your work

Ask in plain words, for example "What did we agree in yesterday's meeting with Acme?" or "Which deals close this
month?". The assistant finds the right app and tool by itself.

An assistant can also import recordings into Arctic as past meetings: it hands over links or a small file, uploads
a file from your computer (up to 5 GB, when it can run commands there, as Claude Code can), and follows the import
until it finishes. Its tools are `arctic_import_recordings`, `arctic_upload_recording`, `arctic_list_recording_imports`,
`arctic_preview_recording_import` and `arctic_retry_recording_import`; [Agent tools](/reference/agent-tools/) lists them
with their parameters. Drive links work once you have connected Google Drive in Arctic, as described in
[Import recordings](/apps/arctic/import-recordings).

What happens when it wants to change something (delete a record, send a document, start a call) depends on a setting
your Owner chooses: by default it goes ahead without asking you. See
[Choose whether assistants ask before acting](/connect/ask-before-acting).

Every call your assistant makes is recorded by the app it reaches and in Admin's log of assistant calls.

## Disconnect an assistant

1. Open the connection page (your profile's **Connections** tab).
2. Under **Connected**, find the connection. Its name starts with `OAuth ·` and the assistant's name.
3. Select **Disconnect**. The assistant is refused from its next call.

To connect it again, repeat the steps for your assistant.

## Troubleshooting

### An app is missing from what the assistant reaches

If the app is not on the connection page at all, you do not have access to it. Ask your Owner to give it to you in
Admin (see [Give people access to the apps](/run-your-company/people)).

If the page lists it under **Not yet**, you have access but the assistant cannot reach it yet:

- You have not signed in to that app. Sign in to it once, then reconnect your assistant (in Claude Code, run `/mcp`
  and reconnect `foxden`) so it fetches the new tools.
- The server does not know the app's address. Ask the person who runs your server.

You can also ask the assistant to call `foxden_status`: it names each app it cannot reach and why.

### The approval page says "This account has no Codefox apps to connect"

The account you signed in with has no access to any app. Ask your Owner for access, or select **Use a different
account**.

### The approval page says "Can't authorize this request"

The assistant sent a request Admin could not accept, often an old one. Start the connection again from your
assistant.

### The page says assistant connections are unavailable

The page reads **Assistant connections are temporarily unavailable on this installation.** The person who runs your
server has switched the gateway off. Ask them.
