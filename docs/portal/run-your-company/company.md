---
title: Set your company's name and brand
type: task
order: 30
who: Owner
mode: connected
---

# Set your company's name and brand

This page lets you, as an Owner, set your company's name and brand once in Foxden Admin, so every connected app shows
the same name, logo, colour, paper size and support address.

## What the apps do with them

| Setting | Where it shows |
|---|---|
| Company name | In every app, in sign-in emails and on documents. |
| Logo | In emails and on documents. |
| Brand colour | Buttons and links in emails and on documents. |
| Paper size | Printed documents and PDFs. |
| Support address | Where people who receive your documents can reach you. |

A connected app reads these from Admin about once a minute. Inside the app, the company name shows without an edit
button, with a note that it is set in Admin. An app that has a brand value of its own keeps using it; the company's
value fills in what the app has not set. An app running alone, without Admin, keeps its own name and brand fields.

Your company's email domain is set with sign-in, not here. See
[Choose how people sign in](/run-your-company/sign-in).

## Change the company name

1. Open **Workspace** › **Company**.
2. Type the **Company name** in the first row. It can be up to 200 characters.
3. Select **Save** in the same row. Your apps show the new name from then on.

## Set the brand

1. Open **Workspace** › **Company**.
2. Under **Brand**, select **Edit brand**. The **Edit the brand** dialog opens.
3. Under **Logo**, drop, paste or choose an image. It must be a PNG, JPEG or WebP file of 256 KB or less. To take a
   saved logo away, remove it in the same field.
4. Under **Brand colour**, pick a colour, or type it as `#` and six characters (0 to 9, a to f), for example
   `#1a7f5a`. Leave it empty to let each app use its own.
5. Under **Paper size for documents**, choose **A4** or **Letter**, or **Each product's own**.
6. Under **Support address**, type an email address, for example `help@example.com`.
7. Select **Save brand**. Connected apps pick it up within a minute.

The **Brand** section then shows what is set. A value you left empty reads **Not set** or **Each product's own**.

## Troubleshooting

### "The logo is larger than 256 KB."

Make the image smaller (fewer pixels, or a WebP file) and try again.

### "Enter the colour as # followed by six characters, each 0 to 9 or a to f."

Type the full six-character colour code, for example `#336699`. Short codes such as `#369` are refused.

### An app still shows the old name or logo

Apps read the company profile about once a minute. If it is still old after a few minutes, check on
**Server** › **Products** that the app is connected to Admin. An app that has its own brand value for something keeps
showing that value: change it in the app.

### There is no Save or Edit brand button

Only an Owner can change these. A person with **View only** in Admin sees the values and the note "Only an Owner can
change these."
