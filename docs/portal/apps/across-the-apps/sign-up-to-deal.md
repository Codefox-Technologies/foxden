---
title: A sign-up that becomes a deal
type: tutorial
order: 30
who: Can use
mode: connected
needs: Pampas, Swift and Fennec on one server and connected; a mail service in Swift
---

# A sign-up that becomes a deal

This tutorial follows one person from a Pampas form on your website to a won deal in Fennec: Pampas hands their
response to Swift as a sign-up, Swift confirms their address and welcomes them with a journey, what they do reaches
their timeline in Fennec, a sales task is made when they warm up, and the won deal is credited back to the marketing
that brought it.

## Before you start

Pampas, Swift and Fennec must be on the same server and connected. On Foxden Admin's **Server** › **Connections** page,
**Your apps, together** shows the two pairs this tutorial uses. While one is not connected, the Owner selects **Connect
the apps** there:

| Pair on the Connections page | What it does here |
|---|---|
| **Forms and Marketing** | A Pampas form adds the people who fill it in to Swift's lists. |
| **Marketing and Customers** | Swift mails the people in Fennec, and what means stop all mail to an address stops both. |

Swift needs a mail service and a sender ([Send your first email](/apps/swift/get-started)), and a topic for the
people who sign up.

## 1. Pair a Pampas form with Swift

1. In Swift, open **Pages and forms** › **Forms** and select **Connect a form**. Swift makes a form that takes
   Pampas' responses, and opens it. Choose the topics a sign-up joins.
2. In Pampas, open the form's **Destinations**, add **Marketing**, and choose the Swift form. Choose the form's email
   field and its yes or no agreement field.

The first Pampas form to send to a Swift form becomes its pair; any other is refused. Until then, the Swift form says
**Finish in Pampas**; after, **Its responses come here**.

## 2. Someone fills in the form

Each response whose agreement is ticked (not a test, not spam) becomes a sign-up in Swift, with the exact words the
person agreed to: the agreement field's label as they saw it. Swift sends its own confirmation email before anything
else, and the person joins the topics once they confirm. While Swift cannot send that email (no mail service yet),
Pampas waits and tries again; nothing is lost. A response sent twice is recorded once.

The sign-up shows on the form's **Sign-ups**, and with Fennec linked, as an entry on the person's timeline in Fennec.

## 3. Welcome them with a journey

1. In Swift, open **Journeys**, select **New journey**, and start from the welcome series shape.
2. Choose **Signs up through a form** as what starts it, and the form from step 1.
3. Write its emails, with waits between them, and read **Before it starts**.
4. A person who can manage Swift starts it.

Each email that goes, and each click, is written on the person's timeline in Fennec, once per email and kind. So
are their visits to your website, one entry a day, once they are known to Swift.

## 4. Hand them to sales when they warm up

Under **People** › **Scores**, a manager publishes the point rules: points for opening, clicking, visiting and the
rest, a threshold such as sales-ready, and the fading. The person's marketing score is kept in Fennec too.

Then add to the journey a **Wait until** step for the threshold, followed by **Task in Fennec**: a task on the person
in Fennec, for the owner of their open deal or a member you choose, due the number of business days you set. A
journey can also start when **A deal reaches a stage** in Fennec.

## 5. The deal is won

The rep works the lead and the opportunity in Fennec as ever ([Move opportunities through the
pipeline](/apps/fennec/manage-opportunities)). When the deal is won, Swift credits it to the touches of its people: open
**Results** and read **By channel** for the channels it is credited to, and **Won deals** for the path that led to it,
from the Pampas form to the signed deal. With an ad platform connected, a conversion can tell the won deal back to the
ads that brought the person.

## Troubleshooting

### Pampas does not offer Swift under Destinations

**Forms and Marketing** are not connected. The Owner connects them on Admin's **Connections** page.

### A response did not become a sign-up

Only a response whose agreement is ticked becomes one, and only once the person confirms their address. A Pampas form
other than the paired one is refused.

### Nothing reaches the timeline in Fennec

**Marketing and Customers** are not working together. Their row on Admin's **Connections** page says what is left to do.
