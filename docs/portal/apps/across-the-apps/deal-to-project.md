---
title: A won deal that becomes a project
type: tutorial
order: 40
who: Can manage
mode: connected
needs: Fennec and Sechura on one server and connected to Foxden Admin
---

# A won deal that becomes a project

This tutorial follows one deal from the day it is won in Fennec: Sechura finds or makes the client, starts their
project, and Fennec shows the project on the deal's page.

## Before you start

Fennec and Sechura must be on the same server and connected to Foxden Admin. The Owner selects **Connect the
apps** on Admin's **Server** › **Connections** page. The connection this tutorial uses is the one between **Work** and
**Customers**, under **Your apps, together**. It says **Working** when it is made.

You need to be able to manage Sechura, because you add a template and approve its automations.

On the screens, the apps go by what they hold: Fennec is **Customers**, and Sechura is **Work**.

## 1. Add the project boards

1. In Sechura, select **Add new** › **From a template**.
2. Under **Solutions**, choose **Projects and resourcing** and select **Use template**.
3. Match its roles to your teams. The delivery team is who a new project goes to when nobody else is named.
4. Open **Settings** › **Changes** and approve what waits. The automation **Deal won → project** is among it, and does nothing
   until it is approved.

## 2. Win the deal

1. In Fennec, open the opportunity and check that it has a company. The project's client is named after it.
2. Move it to won, as ever ([Move opportunities through the pipeline](/apps/fennec/manage-opportunities)).

## 3. Read the project

In Sechura, open the **Projects** board. The new project has:

| In the project | From the deal |
|---|---|
| Its name | The opportunity's title. |
| **Client record** | The client for that company: the one there is, or a new one on the **Clients** board. |
| **Owner** | The person who owned the opportunity, when they are a member of Sechura with the same email address. Otherwise someone from the delivery team. |
| **Won at** | The value, with its currency. |
| **Budget** | The value, only when it is in your workspace's currency. |
| **Start** | The day it was made. |
| **Opportunity in Fennec** | A link back. |

One deal makes one project. If the deal is reopened and won again, no second project is made.

Now give it an end date and its tasks: see [Run your projects](/apps/sechura/projects).

## 4. See it from the deal

Open the opportunity in Fennec again. The **Work** card shows the project under **Made in Work from this opportunity**,
with its stage, its people and its due date. Each person sees only what they may open in Sechura: someone who may not open
the project reads that a record was made, and no more.

## 5. Link the client

To show the client's other open work in Fennec, on the company and on each of its deals, link the client:

1. In Sechura, open **Settings** › **Client accounts**, and add or open the client's account.
2. Find the company in Fennec by its name and select **Link**. You need to be able to use Fennec yourself to search it.

The same account lets the client follow their project in the portal: see
[Run the client portal](/apps/sechura/client-portal).

## Troubleshooting

### The deal is won and no project appears

Check that **Deal won → project** is approved and says **Live** under **Automations**, and that both apps are connected to
Admin. Then open the automation's runs. A run that failed for want of a name means the deal has no company, or **Work**
and **Customers** are not connected.

### The project has no budget

The deal is in another currency than your Sechura workspace. **Won at** still shows its value: enter the budget
yourself.

### Fennec shows no Work card

The two apps are not connected, the person looking has no place in Sechura, or nothing was made for this deal and its company is not
linked to a client account.
