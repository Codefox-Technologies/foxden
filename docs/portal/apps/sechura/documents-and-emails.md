---
title: Make documents and emails
type: task
order: 100
who: Can manage
mode: both
keywords: pdf, signature, sign, template, job sheet, render, placeholder
---

# Make documents and emails

This page lets you turn a record into a PDF or an email in your own words, by hand or from an automation, and send a
document for signature from it.

## Write a document template

1. Open **Settings** › **Documents and emails** and select **New document**.
2. Choose the type of record it is for, and write it. A placeholder such as `{{record.due}}` is filled from the record.
3. Set the paper: A4 or another size, landscape, margin and page numbers.
4. Choose a record under **Preview with record** and select **Preview** to see the real result.
5. Publish it. A document cannot be made until its first version is published, and each later change is a new version.

## Make a document

1. Open a record and find **Documents** on its card.
2. Choose the template. The PDF is kept with the record.

An automation can make it for you, with the step that makes a document: for example when a job moves to done.

## Send a document for signature

Where Corsac is connected, a record's **Files** tab has **Signatures**. Anyone who can change the record can send from it.

1. Select **Send for signature…** and choose a template. These are the ones shared with everyone in Corsac.
2. Check the name, and give the name and email address of each person who signs. Where the record or its board has a
   client linked to a company in Fennec, choose them from that company's people. A box of the template with the same
   name as one of the record's fields is already filled.
3. Select **Send**. Corsac emails each person their link.

The record shows who has signed, checked every five minutes, and whoever sent it is told when it is signed, declined or
runs out. Once everyone has signed, **Signed copy** downloads the signed PDF, for whoever sent it and for anyone who can
change the record and see all its fields. To take it back, select the cross beside it. An automation or an assistant cannot send one.

## Write an email

1. On the same settings page, select **New email**. Give it a name, a **Subject** and a **Body**, with the same
   placeholders.
2. Point an automation's email step at it.

An email cannot be edited once it is made. To change one, write a new one and point the automation at that.

## Troubleshooting

### The template is not offered on a record

It is for another type of record, or it is not published yet.

### A record has no Signatures

Corsac is not connected to Sechura, or you can only look at the record and nothing was sent from it. An Owner selects
**Connect the apps** on Admin's **Server** › **Connections**.

### A placeholder comes out empty

The record has nothing in that field. Preview with a record that has it.

### No email is sent

The server has no mail set up. The person who runs it sets that: see [Running Sechura](/self-host/running-sechura).
