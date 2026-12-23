---
title: Keep contacts and companies
type: task
order: 50
who: Can use
mode: both
---

# Keep contacts and companies

This page shows you how to find and edit the people and companies in Fennec, keep duplicates out, and connect your
mailbox and calendar so your email and meetings land on their timelines.

## Before you start

- You can use Fennec.
- Contacts are the people on opportunities. A person who is not on an opportunity yet is a lead and lives on
  **Leads**: see [Fennec, the CRM](/apps/fennec/) for the difference.

## Find a contact

1. Select **Contacts** in the menu.
2. Pick a tab: **All contacts**, **On an open opportunity** or **Archived**.
3. Search by name, email or phone, or filter by company.
4. Select a contact to see their opportunities and activity.

## Edit a contact

New people start as leads: **+ New lead** on **Contacts** opens the same form as on **Leads**, and the person lands on
**Leads** until their lead is converted.

1. Open the contact.
2. Select **Edit**.
3. Change the name, email, phones, **Job title** or **Company**.
4. Select **Save contact**.

Changing the company moves the person to that company, and creates the company when the name is new.

Type phone numbers in full, starting with `+`, when you can. A local number is read as your team's dialling region,
and a number read in the wrong region does not match the same person later.

To stop working with someone without deleting them, open the record's menu and select **Archive contact**.
**Unarchive contact** brings them back.

## Work with companies

Fennec creates a company when a person arrives with a company name. To add one yourself:

1. Select **Companies**.
2. Select **+ New company**.
3. Type the **Company name** and, if you have it, the **Website (optional)**.
4. Select **Create company**. "Companies are matched by normalized name to prevent duplicates", so "Acme Ltd" and
   "ACME" land on the same company.

A company's page shows its people, its opportunities and its timeline. Under **Sites**, select **Add site** to record
the branches, depots or offices it works from, then put people at each one. Adding a person on a company's page starts
them as a lead at that company.

When Fennec reads a website from a person's work email address, the company shows it marked **from email**. Edit the
company if that is not its website.

## Let a client's people sign in

Once a company has a won opportunity, its people can sign in to one page with what waits on them, such as a document to
sign or a form to fill in, the copies they signed, the rooms and meeting notes you share with them, and their questions
to support. They use their own email address and a code sent to it;
there is no password. This needs Library, with email set up there.
You can do it when you own the company or are a Team lead.

1. Open the company and find **Client sign-in**.
2. Select **Let somebody in**, then the person. Only people with an email address are listed.
3. Select **Let in and email them**. They get the address to sign in at, and stay signed in on that browser for 14
   days.

To end it, select **Shut out** beside their name. They are signed out at once, and every room and page shared with
their own address stops opening for them. A document already sent to them can still be signed from its own email: void it
in Corsac to stop that. If you let them in again, share each room or page with them again.

## Clean up duplicate companies

On a company's page, **Merge or add an alias** leads to the tools for a duplicate: merging one company into another,
or saving another name the company goes by so future people land on it. Merging and the matching settings are for a
person who can manage Fennec; ask them if you find a duplicate.

## Import and export

- **Import CSV** on **Contacts** adds many people at once, up to 2 MB and 10,000 rows a file. You match each column to
  a field and review the first 50 rows before anything is saved. A row with the same email or mobile as someone you
  hold, or the same person at a matching company, is skipped and listed with a link to them.
- **Export CSV** on any list downloads the records the list shows, with its filters applied.

By default, **Contacts** lists the people on an opportunity, so imported people who are not on one are hidden: set the
**People** filter to **Everyone** to see them. To bring in new people to work, import them on **Leads** instead.

## Connect your mail and calendar

When your server has Google or Microsoft 365 set up, each person connects their own account. Fennec then reads your
mail and meetings with your contacts and puts them on their timelines. It only reads: it does not send from your
mailbox or change your calendar.

1. Select **Settings**, then **Integrations**.
2. Select **Connect Google** or **Connect Microsoft 365**.
3. Sign in to your account and allow the access Fennec asks for.
4. Back in Fennec, the card says **Connected as** and your address.

The first sync pulls in mail with your existing contacts, then keeps up in the background. To bring in photos, select
**Import contact photos** on the Google or Microsoft 365 card. It reads your own organisation's directory, so most
contacts outside your company get no photo.

To stop, select **Disconnect**. "Fennec stops reading your mail and calendar until you connect again. What it already
synced stays on the timelines." A person who can manage Fennec can delete a synced
message from the timeline it is on.

## Troubleshooting

### Integrations says Google is not set up here

The server has no Google client, so nobody can connect Gmail or Calendar. The client is set once for every app, in
Foxden Admin under **Connections**; see [Running Fennec](/self-host/running-fennec#google-microsoft-and-email).

### A person I imported is not on Contacts

**Contacts** shows the people on an opportunity until you change its filter. Set **People** to **Everyone**, find
them on **Leads**, or convert their lead.

### The same person shows twice

Fennec matches people by email and mobile, and by name at a matching company. Two records with different emails and no
shared phone are two people to Fennec. Keep the record with the history you need, and archive the other with
**Archive contact**.

### A phone number does not match the right person

The number was saved before your team chose its dialling region, or typed without `+` in another country's format.
Edit the number and type it in full with the country code.
