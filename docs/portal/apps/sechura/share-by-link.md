---
title: Share a view by link
type: task
order: 120
who: Can use
mode: both
keywords: public link, embed, password, expiry, revoke, csv
---

# Share a view by link

This page lets you show one view of a board to people without an account, and take it back.

The page they open is read only. It shows that view's records and visible columns, and never updates, files or history.
For a client who should follow their own work and answer, use the [client portal](/apps/sechura/client-portal) instead.

## Before you start

- A manager has turned on public links under **Settings** › **Sharing**. They are off on a new install.
- You own the board, or you manage Sechura and the board is not private.
- The view is a shared table or kanban.

## Make the link

1. On the view, choose **Share publicly…**.
2. Read **What this link also reveals**, if it is there. It names what a visitor could work out, such as people's names or the order
   of a hidden column.
3. Set when it expires. It lasts 30 days unless your workspace chose otherwise, and up to 366 days. Only a manager can
   choose **Never expires**.
4. Choose what visitors may do: **Let visitors search this view**, or **Allow CSV download of this view**.
5. If it is not for everyone, tick **Ask for a password** and give one of at least 8 characters.
6. Select **Create public link**, then copy it and send it.

The page shows changes within about a minute.

## Put it on your website

Tick **Allow any site to embed this view**, or name up to 10 sites, then select **Save** and copy the code. A link with a password cannot be embedded.

## Take it back

- Select **Revoke link** on the view. It stops at once, and a new link has a new address.
- A manager sees every link under **Settings** › **Sharing**, with who made it and when it was last opened, and can revoke
  any of them or turn all of them off.

If someone changes the view's columns or filter, the link pauses, so nothing new is shown by accident. Look at the view,
then select **Resume link**.

## Troubleshooting

### A visitor reads "This link isn't available"

The link has expired, is paused or was revoked, or public links are off. Open the view's share settings to see which.

### "Only table and kanban views can have a public link."

Make a table or a kanban with the same filter and share that.

### A visitor is locked out

After ten wrong passwords the link refuses further tries for 15 minutes.
