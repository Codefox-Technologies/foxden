# Work through a job in Sechura

A **board** holds records such as jobs or orders. A **record type** defines
the columns those records share. A **view** shows the same records in a
different order, layout or selection. Moving a card in a kanban view can
change the status everyone sees in the table.

**Home** is your day: the records that name you, by date or by stage, the
decisions waiting on you, the SLAs at risk and, with Foxden Admin, today in
your other apps. Tick a record off there when it is done. **Projects** shows every
board you can open as a project. The guides for customers are at
[docs.codefox.ai/apps/sechura](https://docs.codefox.ai/apps/sechura/).

Sign in to the work app. If you have a customer invitation, use the
[client portal](client-portal.md) instead. If the app has no workspace yet,
follow the [first sign-in instructions](../README.md#try-it-from-source).

## Start a project from a list of tasks

1. Open **Projects** and choose **New project**. Name the project.
2. Write one task on each line, with who does it and by when. You can paste
   a list to add many. A person or a date can stay empty.
3. Read the sentence below the tasks. It says who can see the project and,
   if you manage client accounts, which client it is for. Select its
   underlined words to change them. Naming a client tells and shows them nothing.
4. Choose **Start project**. It is made at once and you own it. If the
   button reads **Propose project**, your role can't create boards: a manager
   approves the project first, and then owns it.

**Projects** puts late projects first. **By time** draws each one from its
first date to its last with the share of tasks done. **By person** lists
everyone's open work and what is late. The project's own page is its board,
with how it stands under the name.

## Start with one private board

1. Press Ctrl K (⌘K on a Mac) and choose **New board**. Name it **Site visits** and pick **Jobs** so each
   record is called a job. Leave **Use the records of another board instead**
   unchecked to give these jobs their own columns.
2. Under **Who can see it**, choose **Private**. The initial selection is
   **Everyone**. Choose **Create board**. If the button reads **Propose
   board**, a manager can review it in **Settings → Workspace → Changes**,
   then choose **Approve** and **Apply**.
3. Choose **New job**, enter *Check the north entrance* and press Enter.
   Set **Owner** to yourself, **Status** to **Working on it** and **Due date**
   to tomorrow. Find the job on **Home**. If you assign it to a colleague,
   give them access to the private board first. The starter Owner column
   does not grant access.
4. Open the job. In **Updates**, mention a colleague with `@` and leave a
   note. Check the audience before posting. **Team only** keeps a note
   internal and **Client can see** lets eligible portal contacts read it.
   Choose **Remind me** to set a private reminder, which arrives under the bell.
5. Use the **+** beside the view tabs to add a **Kanban** view grouped by
   **Status**. Drag the job to **Done** and check its status in the table.
   A stage with entry rules may ask for more information first.

If the job disappears from a view, clear its filters and search for the
title. Check **Board options → Trash** for archived records. For a missing
board, ask its owner about access. Even a manager needs access to a private
board to read it.

## Start with an existing process

Choose **Add new → From a template** to browse the gallery. Open a template
to see its boards, automations and dashboards. A manager can match roles to
teams, choose sample data when offered and select **Use template**.
Review any pending changes in **Settings → Workspace → Changes**. After
approval, open the template again to add its sample records while its boards
are still empty. Using a template again can create a second set of
boards. For a customer walkthrough, follow the
[client portal setup](client-portal.md) with test accounts.

### Bring in a spreadsheet

For a spreadsheet, open **Board options → Import CSV/XLSX** on the
destination board. Put column names in the first non-empty row. Map the
title and remaining columns, check the preview and review any row errors
after the worker finishes. Try a small file first. Save old `.xls` files as
`.xlsx`. Split large files at 50,000 data rows, 200 columns or 20 MB,
whichever comes first. The unpacked Excel limit is 100 MB. A CSV row can
use up to 1 MB.

## Plan work across boards

Use **Board options → Manage columns → Add a column** to add **Connect**.
Pick **Choose specific boards** and select, for example, Customers and
Service visits. Open a job and choose the customer and visit in that
column. Each person can select and read only records available to them.
A board outside the selection stays unavailable even if it shares a type
with a selected board.

In **Manage columns**, add a calculated column and choose a lookup to show a
value such as the customer's region or a rollup to total visits. For a
connection to selected boards, specify the source record type as well as
the field. Check the result as someone who will use the board. Rules that
hide records or fields also affect calculated values.

| To answer this question | Choose this view |
|---|---|
| What is due this week? | Calendar with a date field |
| What will slip if a visit moves? | Timeline with a date range and dependencies. Preview date changes and compare a personal baseline. |
| Who has spare hours? | Workload for capacity and absence, Dispatch for bookings |
| How many jobs are open? | Chart for counts or totals, or a dashboard for several boards |
| Which photographs belong to each job? | Gallery with a cover image |

Keep a working view personal or save a shared one for the team. A locked
shared view protects its layout. Use board, record and field permissions to
control access to the data. A filtered view alone cannot restrict access.

## Ask for work or approval

- **Intake**. Add a Form view to collect a new record per submission.
  Select the questions and any conditions, deadline or response limit.
  Check the form with a sample response before distributing its link.
- **Approval**. In **Settings → Workspace → Approval policies**, define the
  reviewers and order. Use an automation to request approval at the relevant
  stage. Staff see requests on **Home** and decide on the record. For client decisions,
  configure [portal access](client-portal.md) for the account.
- **Deadlines**. Define working hours and holidays under **Settings → Workspace**,
  then choose the relevant calendar for an **SLA policy**. **Home** lists the
  commitments that approach their deadline first.
- **Repeating work**. Open a record and choose **Repeat** to create the next
  one on a schedule. **Automations** lists every repeat.

In **Automations**, select the event, conditions and actions. For example,
when a job reaches **Done**, notify its owner. Review the intended
recipients before you turn it on, and open the run history to check each step.

## Share or export a result

For a customer who needs their own records, use the portal. For a read-only
table or kanban view of current work, a manager must first enable
**Settings → Workspace → Sharing**. Check the selected fields, set
an expiry and decide whether to require a password, allow CSV downloads
or allow embedding. Anyone with the link and its required password can
read the published view. Test it signed out and revoke it when finished.

For a file copy, select **Board options → Export view as CSV** or **Export
view as Excel**. For repeatable PDFs, configure **Settings → Workspace →
Documents and emails** and use an automation to render the document. For
a backup, see [the operator guide](operations.md).

## Recover a change

- Open **Board options → Board activity** to undo eligible changes you made
  in the last seven days. For an archived record, use **Trash → Restore**.
  Permanent deletion requires a manager to confirm the title and also
  removes archived sub-items.
- To put a whole board away, choose **Board options → Archive board**. It
  leaves the sidebar, Home and search, and its automations stop. Its records
  are kept: **Settings → Workspace → Archived boards** restores it.
- In **Files**, upload a file with the same name to add a version. Open
  its preview and choose **Versions** to restore an earlier copy. **Board
  files** helps locate attachments across records.
- To reverse a configuration change, open **Settings → Workspace →
  Changes** and choose **Propose undo** in the revision history. Review the
  proposal against later edits before applying it.

## Work on a phone

Open a card or switch to the table. On HTTPS a supported browser can install
the app. Reconnect before editing. The offline cache contains the public
shell only and edits are never queued. If push is configured, choose
**Settings → You → Security** on each device and set quiet hours.
Lock screens can show record titles and board names. See also
[who can see your presence](presence.md).
