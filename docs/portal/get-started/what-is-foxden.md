---
title: Foxden and its apps
type: concept
order: 10
who: Everyone
mode: both
---

# Foxden and its apps

This page tells you what Foxden is, what each app does, and how the apps work together, so you can decide which ones
your company needs.

Foxden is a set of business apps that your company runs on its own server. You choose the apps you want, install
them with one command, and your people sign in to all of them with one account. One server holds one company: its
people, its records and its files stay on that server.

## The apps

| App | What it does |
|---|---|
| [Fennec](/apps/fennec/) | The CRM: leads, contacts, companies, opportunities and the pipeline behind them. |
| [Arctic](/apps/arctic/) | Records, transcribes and searches your online meetings, and writes their notes when AI is on. |
| [Corsac](/apps/corsac/) | Sends documents for signature and seals the signed result. |
| [Pampas](/apps/pampas/) | Builds forms and collects what people submit. |
| [Culpeo](/apps/culpeo/) | A shared inbox where your staff answer your website's visitors. |
| [Cape](/apps/cape/) | Answers and places your team's phone calls. |
| [Vulpes](/apps/library/) | The company's pages, versioned documents and files, and the place the other apps keep their files. |
| [Swift](/apps/swift/) | Marketing: emails, social posts, outreach, pages and ads, and the results of all of it. |
| [Sechura](/apps/sechura/) | Boards for your team's work, with automations, approvals and a client portal. |
| Foxden Admin | The console: your people and their access, sign-in, your company's name and brand, AI, and the server. |

You do not need every app. Install the ones you use; you can add more later with **Add a product** on Admin's **Products** page.

## How the apps fit together

Foxden Admin sits in the middle. Every other app leans on it for the things that should be the same everywhere:

| Admin gives every app | What it means for your people |
|---|---|
| One sign-in | A person signs in once, with Google, Microsoft or an email link, and the button in each app reads **Continue with** and your company's name. |
| One list of people | The Owner gives each person a level in each app on one **People** page. |
| One company name and brand | Your name, logo, colour and paper size are set once and every app wears them. |
| One AI connection | Every app's AI requests go through Admin, with one provider key and the limits you set. With no key, AI is off in every app. |
| One connection for assistants | An AI assistant such as Claude connects once, at Admin, and reaches every app with exactly the access its person holds. |
| One activity log | Admin's **Activity** page shows what happened in Admin and in every app. |
| The server's controls | Admin updates, restarts and backs up every app from buttons. |

Vulpes has a second job: when it is on the server, Fennec, Corsac, Pampas, Culpeo, Swift, Sechura and Admin keep
their uploaded and generated files in it, so the files are in one place and backed up together. Without Vulpes, each
app keeps its files on its own disk.

The apps also talk to each other directly, for the work that crosses them:

- A response to a Pampas form that sends to Fennec becomes a lead there.
- A meeting in Arctic, with its summary and transcript, lands on the contact and the deal in Fennec it was about.
- A deal in Fennec sends its agreements out for signature through Corsac, and every signature comes back to the deal.
- On a new install, Corsac files in Vulpes the signed documents that another app sent for a deal or a room.
- Calls in Arctic with people from your clients on them become call notes in that client's space in Vulpes.
- Cape logs each call on the Fennec contact, and you call a contact from Fennec.
- Culpeo shows who a visitor is in Fennec, and turns a new visitor into a lead.
- Swift mails the people in Fennec, and an address that must get no more mail is stopped in both.
- A Pampas form adds the people who fill it in to Swift's lists.
- A Swift outreach sequence uses your Arctic booking link, Cape's call lists and Culpeo's WhatsApp number.
- A client account in Sechura is linked to its company in Fennec, and the company and its deals show that client's open work.
- Each response to a Pampas form can become a record on a Sechura board.

When you install apps together, or add one later, the installer connects them. Admin's **Connections** page shows each
pair under **Your apps, together**, and whether it works; **Connect the apps** wires any that are off. [Across the apps](/apps/across-the-apps/) walks through some of them end to
end.

## Connected, or running alone

An app is **connected** when it signs in through Foxden Admin. This is the usual setup: when you install two or more
apps, the installer adds Admin and connects them all to it. A connected app:

- signs people in with Admin's **Continue with** button, so there is no separate password;
- takes who may use it, and the company's name and brand, from Admin, and shows those without an edit button;
- uses AI and accepts AI assistants, both through Admin.

An app can also run **alone**, without Admin, when it is the only app on the server. It then keeps its own sign-in,
its own **People** and **Company** pages and its own **Updates** page. It has no AI and no assistant connection,
because both go through Admin. Pages in these docs say at the top whether they assume a connected app, an app running
alone, or either.

## Who does what

- The **Owner** runs Foxden for the company, in Foxden Admin, and can manage every app.
- In each app, a person **can use** it (their own work) or **can manage** it (sets it up for the team). Fennec and
  Cape also have a **Team lead**.
- An **Operator** looks after the server itself. In a small company this is often the Owner.

The [Glossary](/get-started/glossary) explains these words and the others you meet on the screens.

## Next

- [Install Foxden on one server](/get-started/install)
- [Set up your company on your first day](/get-started/first-day)
