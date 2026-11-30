---
title: Set up your company on your first day
type: tutorial
order: 30
who: Owner
mode: connected
needs: Foxden Admin installed, and its setup link
---

# Set up your company on your first day

This tutorial takes you, the Owner, from your first sign-in to a workspace your team can use. You work through the
list on Foxden Admin's **Home** page, one step at a time. Each step here says what to do and links to the page that
covers it in full.

## Before you start

- Foxden is installed, and you have the setup link from the end of the install. See
  [Install Foxden on one server](/get-started/install).
- For the email step: an account with Resend, and a sending domain you have verified there.
- For the AI step, if you want AI: an API key from an AI provider, such as Anthropic.

## Sign in

1. Open the setup link. Admin shows **Welcome to your Foxden**.
2. Select **Continue as** with your address. You are the Owner, and Admin opens on **Home**.

Until your workspace is ready, **Home** shows a card with a numbered list of steps: **Welcome to Foxden** while your
company has no name, then **Get your workspace ready**. A finished step shows **Done**, and the step to do now shows
**Next**. Each step opens the page that finishes it; come back to **Home** for the next one.

## Name your company

1. On **Home**, type your **Company name**, and **Your name** if Admin asks for it.
2. Select **Save and continue**. The name now shows in every app, on emails and on documents.

Your logo, brand colour, paper size and support address are on **Workspace** › **Company**.

Read more: [Set your company's name and brand](/run-your-company/company).

## Choose how people sign in

Your setup link signs only you in. Your team needs a way in: Google, Microsoft or an email link.

1. Open **Server** › **Connections**.
2. On the **Google** or **Microsoft** card, select **Set up**. The dialog lists the redirect addresses to register
   with Google or Microsoft.
3. Paste the client's ID and secret.
4. Select **Save client**. The apps that use it restart.

A provider you set up shows on the sign-in page straight away; you can switch it off on **Workspace** › **Sign-in**.
The email link works once the email sender from the next step is set.

Read more: [Choose how people sign in](/run-your-company/sign-in).

## Set your email sender

Until you set a sender, no app sends email: nobody can sign in with an email link, and Corsac marks a signer it could
not email as **Not emailed**.

1. Open **Server** › **Connections**.
2. On the **Email** card, select **Set up**.
3. Type the **Sender**, such as `Company <hello@company.com>`, and paste your Resend API key as the **Provider key**.
4. Select **Save sender**. The apps that send email restart, and are back in a minute or two.

Read more: [Set up outgoing email](/self-host/email).

## Check your apps are connected

1. On **Home**, find the **Products** table.
2. Check that every app shows **Running** under **Status**. An app that does not answer shows why, and
   **Needs your attention** on **Home** says what to do.

## Invite your team

1. On **Home**, select **Invite someone**.
2. Type the person's **Email**, and their **Name** if you want.
3. Open **Product access** and give them a level in each app they need. Everything starts at **No access**.
4. Select **Create invitation**. Admin shows the invitation link once.
5. Copy the link and send it to the person yourself. Admin sends no invitation email. The link expires after 7 days.

When they accept, they sign in with one of the ways in you set up. You change what each person can do later on
**Workspace** › **People**.

Read more: [Give people access to the apps](/run-your-company/people).

## Turn on AI

This step shows only when one of your apps uses AI. Skip it if you do not want AI: every app works without it, and
its AI features stay off.

1. Open **Workspace** › **AI**.
2. Under **Set up**, open **Add a key** if it is not open already.
3. Paste your provider's API key under **Key**.
4. Select **Save key**. Admin checks the key with the provider before it saves it.

Each app starts with a limit of 500 calls a day and $100 per 30 days. Change them under **Limits and models**.

Read more: [Turn on AI and watch what it costs](/run-your-company/ai).

## Connect your assistant

1. On **Home**, select **Connect your assistant**.
2. Pick your assistant, such as Claude, Cursor or VS Code, and follow its steps.
3. Sign in, then select **Allow access**. Your assistant now reaches every app you can use, with your access.

Every person on your team can do this for themselves. Read more:
[Connect your AI assistant](/connect/ai-assistant).

## What you have now

Once a way to sign in exists and a second person is in or invited, the list leaves **Home**, and the page shows your
workspace at a glance instead: people, AI spend and assistant calls, the server, the week across your apps, your
apps and recent sign-ins.

From here:

- Learn each app in [Use the apps](/apps/).
- Decide what people can see in [Sharing levels](/run-your-company/sharing).
- Keep the server healthy with [Self-host](/self-host/).
