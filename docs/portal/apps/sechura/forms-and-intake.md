---
title: Take in work with forms and email
type: task
order: 70
who: Can manage
mode: both
keywords: public form, embed, pampas, mailbox, imap, mailgun, webhook, request
---

# Take in work with forms and email

This page lets you turn a form's answers, an email or another system's message into records on a board.

## Make a form on a board

1. On the board, select **Add a view** and choose **Form**.
2. Choose the questions. Reword each as people should read it, add help, and say which are required. A question can depend
   on an earlier answer, or be hidden and filled from the link.
3. Set the button's words, and what people see once they have sent it.
4. To stop taking answers, set a closing date or a number of responses, and write what people read after that.

People who can add records to the board can fill it in at once.

## Open the form to the public

A manager does this part.

1. Open the form view and select **Make a public link**.
2. Send the link, or select **Embed form** and copy the code into your website. You can allow any site, or
   name the sites that may show it.

Anyone with the link can send the form. Each response makes a record in your name, and nobody can read records through
it. **Replace link** makes the old one stop; **Turn off** closes the form.

To send people to your own page after they answer, a manager first lists the site under **Settings** › **Sharing**, in
**Form redirects**.

## Take in what a customer asks support for

Where Culpeo is connected, whoever answers a conversation there selects **Add to Work** and chooses a board they can add
records to. The record starts with the customer's words and a link to the conversation, as an update only your team sees.
When the record is done, Culpeo tells whoever holds the conversation, so they can write to the customer.

A board that requires more than a title is not offered. The Owner connects the two apps first.

## Take in what a meeting agreed

Where Arctic is connected, **Add to Work** beside a meeting's **Action items** makes each chosen item a record on a board,
with its person and its due date where the board has a place for them. Finish the record, and the item is ticked off in
the meeting. See [Read a meeting](/apps/arctic/read-a-meeting).

## Use a Pampas form

Use Pampas when you want its designs, its logic or its own links. The Owner first connects the two apps, on Admin's
**Server** › **Connections**.

1. In Pampas, open the form's **Destinations** and add **Work**. You need to be able to add records to the board.
2. Choose the **Board** and the answer that becomes the **Record title**.
3. Match each field to a question. Answers you match to nothing are kept on the record as an update.
4. Save. Each response from then on makes one record, in your name, with its files and a link back to the response.

In Sechura, **Forms** in the board's options lists the Pampas forms that feed it, and can make a new one for the board.

A response that is edited or deleted in Pampas later adds a note to its record. It never changes the record's fields.

## Take in email

1. A manager opens **Settings** › **Mail and webhooks** and selects **New mailbox**: one read by IMAP, or an address
   served by Mailgun.
2. On the board, write an automation that starts when an email arrives in that mailbox and creates a record. See
   [Automate a board](/apps/sechura/automations).

## Take in messages from another system

1. On the same page, select **New endpoint**. Give the sender its address and its secret.
2. Write an automation that starts from that webhook.

**Webhooks out** on the page holds the signing key for each system your automations call.

## Troubleshooting

### Pampas does not offer Work under Destinations

The two apps are not connected. The Owner selects **Connect the apps** on Admin's **Server** › **Connections**.

### Pampas says no form can fill a required field

The board requires a field that a form cannot answer, such as a link to another record. Make that field optional in
Sechura.

### Emails arrive and no record appears

Check that the mailbox is under **Settings** › **Mail and webhooks**, and that the automation says **Live** and names that
mailbox.
