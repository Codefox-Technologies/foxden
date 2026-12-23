---
title: Outreach across the apps
type: tutorial
order: 40
who: Can use
mode: connected
needs: Swift, Fennec, Cape, Culpeo and Arctic on one server and connected; an outreach mailbox
---

# Outreach across the apps

This tutorial follows one outreach sequence through five apps: Swift writes from your own mailbox with your Arctic
booking link, puts the person on a Cape call list, sends a WhatsApp template from Culpeo's number, and stops the moment
they answer; the reply and every touch land on the person's timeline in Fennec, where it becomes a deal.

## Before you start

The Owner connects the apps on Foxden Admin's **Server** › **Connections** page, with **Connect the apps**. There,
**Your apps, together** shows the pairs this tutorial uses:

| Pair on the Connections page | What it does here |
|---|---|
| **Marketing and Customers** | Swift reads the people in Fennec, and writes its outreach on their timeline. |
| **Marketing and Meetings** | Outreach mail carries the sender's own Arctic booking link. |
| **Marketing and Phone** | A sequence puts its people on Cape's call lists, and Cape asks Swift before each call whether the person is still in. |
| **Marketing and Support** | A sequence sends approved WhatsApp messages from Culpeo's number, and what comes back reaches Swift. |

You also need an outreach mailbox of your own under Swift's **Settings** › **Outreach**, a booking link in Arctic,
Cape set up to call out ([Set up Cape for your team](/apps/cape/set-up-for-your-team)), and WhatsApp connected in
Culpeo with at least one approved template.

## 1. Write the sequence

1. In Swift, open **Outreach** and select **New sequence**.
2. Step 1, an email from your mailbox. Put `{{booking_link}}` in it: Swift asks Arctic for your default booking link
   and adds a reference of its own to it.
3. Step 2, a call, two business days later, with the note the caller reads in Cape.
4. Step 3, a WhatsApp message: choose one of Culpeo's approved templates and fill its variables.
5. Step 4, a LinkedIn note, done by hand from **To do by hand** on the Outreach page.
6. Read **Before it starts**. A person who can manage Swift starts it.

## 2. Add the person

On the sequence's page, select **Add people** and find the person (they must be a contact in Fennec for the call and
WhatsApp steps). Swift checks them against your rules for their country and shows their first message as it would go.

## 3. The email goes, with your booking link

The email goes from your mailbox, inside the hours the sequence allows in the person's own time zone. It is written on
the person's timeline in Fennec as an outreach touch. If they book a meeting through your link, Arctic tells the suite
that a meeting was booked with Swift's reference, and Swift stops their sequence: **Booked a meeting**.

## 4. The call, in Cape

When the call step is due, Swift puts the person on the sequence's call list in Cape (Cape makes the list the first
time). Swift sends their Fennec contact, name, company and the note; Cape reads their numbers from Fennec. Before each
dial, Cape asks Swift whether the person is still in the sequence, and refuses the dial if not, or if Swift does not
answer. When the agent wraps the call up in Cape, its outcome comes back to Swift and shows on the person's step; a call
wrapped as a booked meeting counts among the meetings booked.

## 5. The WhatsApp message, from Culpeo

When the WhatsApp step is due, Swift asks Culpeo to send the template to the person's Fennec contact, and Culpeo reads
their number from Fennec. Before each try, Culpeo asks Swift whether the step is still on. What comes back reaches
Swift: the message went or failed, the person wrote, agreed or opted out. Opting out stops the sequence.

## 6. They reply

A reply to the email stops the person's sequence (**Replied**) and waits in Swift's **Inbox**, in its outreach queue.
Answer it there from your mailbox; an answer an agent drafted waits for you or a manager to send it. The reply is on the
person's timeline in Fennec too.

## 7. It becomes a deal in Fennec

The rep converts the lead into an opportunity in Fennec, with every outreach touch, the reply and the call already on
the timeline ([Work your leads](/apps/fennec/work-your-leads)). Once the person is in a deal, any sequence they are
still in stops (**In a deal now**).

## Troubleshooting

### The call step says Cape could not take the person

Cape's reason is on the step: most often no number in Fennec, or a number Cape's calling rules do not allow.

### The WhatsApp step was skipped for a United States number

Meta does not deliver marketing templates to United States numbers. Use a utility template, or skip the step.

### `{{booking_link}}` is empty

You have no booking link in Arctic, or **Marketing and Meetings** are not connected.
