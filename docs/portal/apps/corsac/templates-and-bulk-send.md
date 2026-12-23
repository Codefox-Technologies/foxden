---
title: Reuse documents with templates
type: task
order: 50
who: Can use
mode: both
---

# Reuse documents with templates

This page lets you keep a document you set up once as a template, then start new documents from it: one at a time,
or one for each person on a list.

## Before you start

- You can use Corsac.
- You have a document with its recipients and fields set up. It can be a draft, or one you already sent.

## Save a document as a template

1. Open the document.
2. Open its menu and select **Save as template**.
3. Type the **Template name** and select **Save template**. The template's page opens.

The template keeps the PDF, the fields, the signing order and the send settings, except access codes and the signing
deadline, which belong to one document. Each recipient becomes a role, named
after the person (for example, if Ada signed the original, the template has a role called Ada). Rename a role to
something general, such as Client or Supplier, by editing the recipient's name in the builder: select **Edit in
builder** on the template's page.

On a template, a **Text** or **Checkbox** field can be **Read-only (sender-filled)**: select it in the builder and
tick that box. A text field then takes a **Prefilled value**; the signer sees the value but cannot change it.

Templates are listed under **Templates** in the sidebar. A template's **Roles** card shows each role and what it
does; **Documents made from it** counts how often it has been used.

## Start a document from a template

1. Open **Templates** and open the template.
2. Select **Use this template**.
3. Check the **Document name**. It is what the draft, and its emails, are called.
4. For each role, type the person's **Full name** and **Email**.
5. Select **Create draft**. Corsac creates a draft with everyone and every field in place.
6. Check the fields, then select **Send for signature** in the builder, as in
   [Send a document for signature](/apps/corsac/send-a-document).

## Send one document to each person on a list

Bulk send makes a separate document for each row of a CSV file and sends them all. It takes up to 500 rows.

1. Open the template and select **Bulk send**.
2. Copy the **Expected CSV header**. It has a `Title` column, a `<Role> name` and a `<Role> email` column for each
   role, and a `Prefill: <field label>` column for each text or checkbox field that has a label.
3. Build your list under that header, one row per document. `Title` is optional, and a blank prefill cell leaves that
   field for the signer. A checkbox prefill takes `checked`, `true`, `yes`, `y`, `x` or `1`, in any case.
4. Paste the list into **Recipients, as CSV**, or select **Or choose a CSV file**.
5. Select **Check rows**. Corsac checks every row and shows its status.
6. Fix any row it flags. Nothing is sent until every row is ready.
7. Select **Send** with the number of documents (for example **Send 40 documents**). The list then shows the documents as
   they go out, with any row that could not be sent and why.

Every document made this way is an ordinary document: track it from **Documents** like any other.

## Let anyone sign their own copy from a link

A template with exactly one signer role, and no approver or viewer, can have a direct link: a public address where
each visitor gives their name and email, confirms it with an emailed code, and signs a copy of their own. A direct
link is created and turned off through the Corsac API or an AI assistant, not on screen; see
[Use the Corsac API](/connect/corsac-api). Once it exists, the template's page shows it under **Direct link**.

A direct link needs email: each visitor proves their address with a code Corsac emails them. While mail is off, the
link page says **This link cannot be used yet**.

## Archive or delete a template

Open the template's menu and select **Archive** or **Delete**. Documents already made from the template are not
affected. When an integration, such as Fennec, draws documents from the template through an API key, Corsac warns
you first: deleting the template makes that integration fail until it is pointed at another template.

## Troubleshooting

### The template says Not ready to use

The template has no roles yet, or a signer role has no required field. Select **Finish in the builder** and add them.

### Check rows reports The file cannot be used

The CSV's columns do not match the template, or the file has nothing to send. The message says which, such as
`Missing column "Client email"`, an unknown column, a column that appears twice, an empty file or a header with no
rows. Copy the **Expected CSV header** again and keep its column names as they are. A file over 500 rows is refused
too: split it into several batches.

### A row is flagged

Each flagged row says why: a missing name or email, an address that is not an email address, a checkbox prefill
that is not one of the accepted words, a row that repeats an earlier one (**Duplicate of an earlier row**), or a row
with **More cells than the header has columns**. Fix the row and select **Check rows** again.
