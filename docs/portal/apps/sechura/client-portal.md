---
title: Run the client portal
type: task
order: 130
who: Can manage
mode: both
keywords: client account, contact, invitation, branding, custom domain, preview
---

# Run the client portal

This page lets a person who can manage Sechura show clients their own work, and take their answers and requests.

A client signs in to a portal of their own. They see the boards you chose, only the records that belong to their
account, and only the fields you picked.

## Turn it on

1. Open **Settings** › **Client portal** and select **Turn on**.
2. Under **Branding**, set the name clients read, your accent colour and your logo. With none set here, clients see the
   company's, from Foxden Admin.
3. Choose whether clients may set a password. Without one, they sign in with a link sent by email each time.
4. If you want your own address, add it under **Custom domains**, make the DNS record it shows, and select **Verify**.

Turning the portal off signs every client out.

## Add a client and their people

1. Open **Settings** › **Client accounts** and select **Add account**.
2. Open the account and **Add contact** for each person who should sign in.
3. Read **The invitation, as it will be sent**, then select **Send invitation**. The link in it works for seven days.

If Sechura is linked to Fennec, link the account to its company there. **Bring in contacts** then offers the company's
people, and the company's page in Fennec shows this client's open work. Bringing people in invites nobody: you still send
each invitation.

## Show a board to clients

1. Open the board's options and select **Client portal…**.
2. Turn on **Show this board in the client portal**.
3. Under **Which records clients see**, choose none yet, all of theirs, or only some, by a rule.
4. Under **Fields clients see**, tick the fields. A field can carry another name for clients.
5. Under **What clients can do**, choose from comment, upload files, approve, raise requests and follow. A request needs a
   form from the board.
6. Open **Preview as a client**, choose an account, and read what a contact there will see. Do this each time you change
   the board.

A record belongs to a client through its client account. A record with none is never shown.

## Give a board to one client

For work that belongs to one client, such as their project, choose them under **Who this board is for**, in the same
**Client portal…** panel. No other client then sees the board or its name.

- New records on the board belong to that client and start hidden from them.
- Records already there keep the client they have. **Give** offers the ones with no client to this one, still hidden.
- To show a record, open it and use its **Client** line. To show several, select them in a table and choose **Client**.
- **Invite their people** lists the contacts you added at that client, each with **Send invitation**.

A person who can manage Sechura chooses the client. The board's owner can then show and hide its records, and invite
the contacts already added.

## Work with a client

On a record, an update marked **Client can see** goes to the client, and one marked **Team only** does not. What clients
write arrives under **Updates** and in your notifications.

Clients answer in the portal. The emails it sends have a link to the item, and say that a reply to the email is not added
to it. If a client replies to one anyway, nothing appears on the record: ask them to write in the portal. A mailbox
under **Settings** › **Mail and webhooks** does not change this. It can start an automation, not carry on a
conversation.

## Show their work on the client's one page

With Fennec and Vulpes connected, a client's person can have
[one page for everything you share](/apps/library/share-pages-and-rooms). Once a colleague lets them in from their
company in Fennec, that page also lists the approvals that wait for them here, and the boards you show them, with how
many items are open. Selecting one signs them in to the portal.

It lists only what they already have here. The portal is on, their account is linked to that company in Fennec, and
they are an active contact of it with the same email address. When they are shut out in Fennec, they are deactivated
here too.

## When someone leaves

Open the client account and **Deactivate** the contact. They are signed out and can no longer sign in. Archiving
the account does it for everyone there.

They may also have a [public link](/apps/sechura/share-by-link), which works without the portal: revoke it too.

## Troubleshooting

### A client sees no boards

The board is not turned on for the portal, no record is linked to their account, the rule lets none through, or
the records are still hidden from them. Preview as that account to see which.

### A client's sign-in link does not work

It lasts 15 minutes and works once. They can ask for another on the portal's sign-in page.

### Invitations wait

The portal is off. Turn it on under **Settings** › **Client portal**.
