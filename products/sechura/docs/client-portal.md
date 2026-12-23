# Share work with a client

Each customer has a **client account**. Each contact belongs to exactly
one account. A person working with two customers can have two contacts
with the same address. Staff and client sign-in are separate, even when
the addresses match. The portal starts switched off.

## Invite your first customer

1. A manager checks [outgoing mail](operations.md#configure-delivery) and
   confirms that both the app and worker have `PORTAL_DATABASE_URL`. The
   portal uses its own database role, `wl_portal`. It cannot fall back to
   the staff connection.
2. Open **Settings → Workspace → Client accounts**, enter a name, choose
   **Add account** and open the new account. Choose **Add contact**. Adding someone does
   not send an invitation.
3. On the board, open **Board options → Client portal**. Choose which of
   the account's records clients can see, which fields to include and
   which actions to allow. You can start with no records, show all of
   theirs or narrow the selection with a rule on the record's own fields.
   Check the account on the records you intend to share.
   For work that belongs to one customer, a manager chooses them under **Who this
   board is for**. No other client then sees the board or its name. New
   records on it belong to that client and start hidden. Existing records
   keep the client they have. Show a record from the **Client** line on its
   card, or select several in a table and choose **Client**. The board's
   owner or a manager decides this, and can send an invitation to a contact
   a manager has already added.
4. Save the changes or ask an authorised person to apply the proposal.
   The board owner or a manager on a shared board can apply the change
   directly. Wait for the portal copy to finish updating, then choose
   **Preview as a client** and select the account. The preview also
   respects your own access. Check a second account to confirm that the
   first customer's work stays private.
5. Under **Settings → Workspace → Client portal**, check the display name,
   logo and accent and choose **Turn on**. Review any other boards already
   set to appear. Return to the client account and choose **Send invitation**
   for the intended contact.

To change the appearance, open **Client portal → How clients see it →
Customise** on the board. The preview uses real rows for one account.
Changing the layout alone keeps the board available. Changing what clients
can access hides the board while the worker rebuilds its copy. Review
changes or choose **Propose undo** under **Settings → Workspace →
Changes**. A field rule can prevent a field from being shared again.

## Use the portal as a customer

Open the invitation or go to `/portal` at the address the team supplied.
Request an email link and confirm it on the landing page. If asked, choose
the account you want to open. Invitations last seven days. Ordinary
sign-in links work once within 15 minutes. A team that allows passwords
can also offer password sign-in.

**Home** shows work waiting for you, boards, progress and recent changes.
Open a record to see details, related records, messages and history the
team has shared. Refresh for the latest changes. History starts when the
record or field became visible to you. Calculated fields show their
current value. The actions available depend on the board.

| Action | What happens |
|---|---|
| Comment | The conversation is visible to the team and contacts who can open the record. You start following the record. |
| Upload | Attach a PDF, office document, photo or text file to a visible file field or your own message. The limit is five files per upload and 10 MB per file. A proxy may limit the total request. |
| Review | **Home** lists the work addressed to your account. Open it to approve or send it back. Someone who requests or changes the work cannot approve that same change. |
| Request | Complete the board's request form. The new record belongs to your account automatically and you follow it. |
| Follow | Receive messages and status changes. **Updates** shows recent notices. Opening a record marks its updates read. |

Emails cover approvals, replies and changes on records you follow. A
message or status that is no longer visible also disappears from Updates.
Staff must choose **Client can see** to share an update. Agent comments
remain internal.

Customers answer in the portal. Its emails set no `Reply-To`, so a reply goes
to the `EMAIL_FROM` address and is never added to the record. This holds
with `EMAIL_INTAKE` on too: an email received there can only start or
resume an automation.

With Fennec and Vulpes Library linked, a contact whom a colleague let in from
their company in Fennec also finds their approvals and boards on the page
Library keeps for that client. Opening one signs them in here. The account
must be linked to that Fennec company and the contact must be active.

## Set up requests and branding

A request form must be a shared Form view of this board. Expose every
field the form asks for and include every required field. Select the form
under the board's permitted client actions. A catalogue board reachable
through a link only supports reading.

The workspace's **Client portal** page also controls the invitation
introduction, email sign-off, portal name and whether public forms and
views use the portal brand. Their Codefox byline stays in place. Using
the portal's branding leaves public links public.

A proposal over the tools sets a board's layout by field key. Only exposed fields can appear.

| Setting | Meaning when set |
|---|---|
| `name`, `labels` | Client-facing board and field names, including in email |
| `list`, `cards`, `linked` | Ordered fields for lists, cards and links. Default layouts show up to five, four and three fields respectively. |
| `status`, `kanban` | Main status and board grouping. Use `"off"` for `kanban` to offer a list only. |
| `details`, `sections` | Fields to show first, then the order of details, links and conversation |
| `words` | Singular and plural item names and section headings |

A machine connection may propose the layout only. People decide in the
app which records, fields and actions to expose. See the [API guide](mcp-server.md).

## Use a custom domain

1. Add the bare host name under **Custom domains**, for example
   `portal.example.com`. Point its CNAME at `PORTAL_CNAME_TARGET`, or
   at the host in `BASE_URL` if the target is unset.
2. Configure TLS on the reverse proxy for that host. Set the forwarded
   host yourself. The app reads `X-Forwarded-Host` before `Host`.
3. Choose **Verify**, open the portal on that domain and check a test
   invitation. Invitations use the earliest verified host or `BASE_URL`.

Before mailing a link the portal checks the custom host again. A missing
or changed CNAME invalidates the verification, outstanding links and
sessions on that host. A temporary DNS failure leaves verification
unchanged. Remove an unused host before its domain expires. Removing it
ends its sessions.

## Troubleshoot access

- **Missing board or record**. Check the workspace switch, account,
  visibility rule and board rebuild. A missing record, a hidden record
  and a board being rebuilt all return the same 404.
- **No link**. Check the address, account and mail service. Limits are
  five links per address per hour and ten requests per IP per 15 minutes.
  Turning the portal off ends every portal session and invalidates
  outstanding sign-in links. Send fresh invitations after reopening.
- **Password refused**. Passwords are optional and require at least 12
  characters. Five failed attempts lock a password for 15 minutes.
  Turning passwords off deletes existing portal passwords.
- **Access stopped in Admin**. An Owner can stop one contact's access on
  Admin's **Shared outside** page, which also lists the workspace's public
  views and forms. The contact is deactivated here and signed out. A manager
  can reactivate them on the client account.
- **Wrong account**. Sign out and choose the correct account on the next
  sign-in. Portal sessions last 14 days and renew with use. A staff
  session, public link or API key cannot sign a contact in.
