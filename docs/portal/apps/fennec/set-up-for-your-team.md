---
title: Set up Fennec for your team
type: task
order: 70
who: Can manage
mode: both
---

# Set up Fennec for your team

This page walks a person who can manage Fennec through the settings to make before the team starts: the business
clock, your brand, pipelines, lead stages, routing, agreements and people.

## Before you start

- You can manage Fennec. The Owner can always; anyone else gets the level from the Owner in Foxden Admin, or from
  another person who can manage Fennec when it runs alone.
- Open **Settings** from Fennec's menu. Its pages are grouped under **You**, **Workspace**, **Sales process**,
  **Data and records**, **People and access**, **Connections** and **Server**.

Every page below can be changed later. Two choices are worth making before anyone imports data: the business clock and
the dialling region.

## Set the business clock and dialling region

With Admin connected, Fennec uses the country and time zone set there, under **Workspace** › **Company**, until somebody
chooses here. With neither, a new install runs on UTC with no dialling region, and the Overview says so: "Your business time zone (UTC for now)
and dialling region (none for now) are not set."

1. On the Overview, select **Pick**. The **Business clock** dialog opens.
2. Choose the **Business time zone**. "The working day, due dates, SLAs and every date on screen run on it."
3. Choose the **Dialling region**: "The country a number typed without + is read as."
4. Set the **Working days**, the **Working hours** and the day the **Week starts on**.
5. List your **Public holidays** as dates such as `2026-12-25`, separated by commas. Dates do not recur, so add each
   year's.
6. Select **Save**.

Pick the dialling region before you import people. Fennec uses it to read phone numbers and to spot the same person
twice, and "Changing it later means re-deriving stored numbers." The same dialog opens from **Settings** ›
**Workspace**. A row that says it is set on the server is fixed by the person who runs your server.

## Name your brand and its sender

1. Open **Settings** › **Workspace**.
2. Under **Brands**, select the **Edit** pencil beside your brand.
3. Set the **Brand name**, the **Sender name** and the **Sender email** its mail goes out from. With Admin connected,
   your first brand is the company itself: its name is Admin's, shown with a **Set in Admin** link instead of a field.
4. If you send agreements, fill in **Signs contracts as**, **Signatory title** and **Signatory email**: the person who
   signs for your side.
5. Select **Save brand**.

Fennec sends mail only when email is set up on the server, and the sender's domain must be one your email service
accepts. See [Set up email](/self-host/email).

## Shape your pipelines

1. Open **Settings** › **Pipelines**.
2. To change a stage, open its actions and edit its name, **Weight** (0 to 100), **Colour** and **Days before stuck**.
3. To add a stage, select **+ Add stage**. Won and lost stages stay at the end.
4. To retire a stage, select **Archive stage** and pick where its opportunities move. **Remove stage** works only for a
   stage that has never been used.
5. To add a pipeline, select **New pipeline**, name it and pick its **Brand**. It starts with Qualification, Proposal and
   Negotiation, then Won and Lost.

Choose which pipeline the workspace works out of under **Settings** › **Pipelines**. "Won and lost
stages are fixed: every closed opportunity is counted in them."

## Set the lead stages

Lead stages are edited where they are used: on the **Leads** board, open a stage's menu. From there you can
**Rename** it, move it, **Archive** it, and switch three things:

- **Pipeline starts here**: calls and emails to a lead at this stage or later count as pipeline.
- **Can convert from here**: a lead at this stage can become an opportunity.
- **Worked on the Opportunities board**: leads at this stage show on the Opportunities board instead of the Leads page.

Lead sources and company sizes are on **Settings** › **Fields and lists**. The other dropdowns (call outcomes,
disqualify and lost reasons, regions) are changed with **Edit list…** wherever they appear.

To call records something else ("an Enquiry, a Project, a Reseller"), use **Settings** › **Workspace**, under
**What records are called**.

## Route new leads and set the reply deadline

1. Open **Settings** › **Automation**.
2. Select **Route new leads**.
3. Under **Who gets new leads**, choose **Take turns, fewest open leads first** or **One person**.
4. Tick the people to take turns among, or nobody for everyone.
5. Under **Only leads from**, tick channels, or nothing for every channel.
6. Select **Save routing**.

Routing applies "Only a lead nobody owns yet. A lead someone adds by hand stays theirs."

A new lead gets a first-response task, due within one business day on a new install. To change the deadline, open any
first-response task and use the pencil beside its SLA: "How many business days a new lead may wait for its first
reply", from 1 to 10. The same pencil sets **Reply task for new leads from**: the channels whose new leads get the task,
website and referral on a new install. Imports, captures and repeat enquiries never get one.

A new install also has seven rules. One tells the managers when a first-response task goes overdue, and one makes a
kickoff task when an opportunity is won. Four draw an agreement: the NDA when an opportunity is opened at or moved to
**Qualified**, and the SOW, with a quote, when it is opened at or moved to **Proposal**. The last proposes the win when the SOW comes
back signed. The five agreement rules show as inactive until Fennec and Corsac are linked. Other rules are listed on
**Automation** too. Each one watches for one event
and does something about it; its conditions and actions are edited as JSON.

## Send agreements through Corsac

Fennec drafts each opportunity's agreements in Corsac from a template. This needs Fennec and Corsac linked on the
server. With Admin connected, the Owner links them with **Connect the apps** on Admin's **Server** › **Connections**
page; otherwise see [Running Fennec](/self-host/running-fennec#links-to-other-apps).

1. In Corsac, make a template for each kind of agreement.
2. Set each template's sharing to **Share with members**, so Fennec may use it.
3. In Fennec, open **Settings** › **Integrations** and find the agreement templates. Fennec asks Corsac for
   its own.
4. For each kind of agreement (**NDA** and **SOW** on a new install), pick the template.
5. Say which role is **Our signatory** and which is **The other company's signer**.
6. Save.
7. Make sure your brand has someone in **Signs contracts as** (see above).

"A kind with no template is never drawn." To be told when a signer opens a document, use **Tell the owner when a
signer opens a document** on **Settings** › **Automation**.

## Invite a partner to the portal

A person who can manage Fennec opens a referral partner's page and, under **Portal access**, selects **Invite to
portal**, then enters the person's **Name** and **Email**. The partner's status must be **Active** (usually once the
agreement is signed); otherwise Fennec says "The portal lets people in only while the partnership is Active" and
sends nothing. Only referral partners have a portal, and an address cannot belong to two partners.

The invitation link works once and expires in a week. When the server sends no email, Fennec says "This server sends
no email, so send this link to them yourself", and a partner who selects **Forgot your password?** is told to ask
their contact for a new link. **Revoke** signs a person out at once; **Restore** lets them back. The partner's side is
[Use the partner portal](/apps/fennec/partner-portal).

## Add currencies, fields and targets

- **Settings** › **Workspace**, **Currencies**: the currencies you bill in, and the one every picker starts on. Amounts are never
  converted between them.
- **Settings** › **Fields and lists**: open **Leads**, **Contacts**, **Companies** or **Opportunities** and select
  **Add field** for a field of your own. To change a record page's layout, open a record and press **Edit layout**.
- **Settings** › **Sales targets**: revenue targets per period and calling targets, for the team or one person. See
  [Read your sales numbers](/apps/fennec/read-your-numbers).

To hide a page the team does not use, point at it in the menu, open its **⋯** and choose **Hide for the team**. Nothing
in it is deleted.

## Give people their level

With Admin managing your people, Fennec's **People** page leads to Admin. The Owner gives each person
**Can use**, **Team lead** or **Can manage** for Fennec on **Workspace** › **People**. See
[Give people access to the apps](/run-your-company/people).

When Fennec runs alone:

1. Open **Settings** › **People**.
2. Under **Invite someone**, enter the **Email address**.
3. Choose the **Level**.
4. Select **Send invitation**. Fennec gives you a link to pass on yourself.

To change someone's level later, open the **⋯** menu in their row and select **Let them manage** or **Can use only**.
**Make team lead** in the same menu lets them see the team's numbers, and **Deactivate** stops them signing in. Nothing
they made is deleted.

Fennec always keeps one person who can manage it: "Give someone else that level first."

## What is set in Admin instead

When Fennec is connected to Admin, some settings have one home there:

- **Company**: your company's name and brand come from Admin; the **Company** row in Fennec's settings leads there. A Fennec running alone keeps its name on **Workspace**. See
  [Your company's name and brand](/run-your-company/company).
- **People**: when Admin manages people, as above.
- **Updates**: Admin updates and restarts every app.
- **Sign-in**: people sign in through Admin. See [Sign-in](/run-your-company/sign-in).
- **AI**: call notes and drafted agreement lines use the AI set up in Admin. See
  [AI](/run-your-company/ai).

Fennec's own **Activity log** and **Background work** stay in Fennec.

On **Settings** › **Workspace**, **This setup** lets you download this instance's setup as one file, or apply one from
another instance. "It never holds people, keys or records."

## Troubleshooting

### A pipeline cannot be archived

"{name} is the default pipeline. Choose another default in Settings → Pipelines first." A pipeline with open
opportunities cannot be archived either: close or delete them first, since an opportunity never changes pipeline.

### Agreements says no pipeline sends an agreement yet

No kind of agreement is set on the pipeline. Open an opportunity on it, and on its **Agreements** card use
**Edit list…** to add one.

### An invited person never got an email

Fennec does not email invitations. Copy the link it shows after **Send invitation** and send it yourself. If the link
is lost, invite them again for a new one.

### A business clock field cannot be changed

It is set on the server. Ask the person who runs your server to change it there.
