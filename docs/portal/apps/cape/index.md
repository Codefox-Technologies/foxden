---
title: Cape, the call centre
type: concept
order: 60
who: Everyone
mode: both
---

# Cape, the call centre

Cape is a call centre in the browser. Your team answers and places phone calls on its **Phone** page, team leads
watch and help live, and the people who manage Cape set up the numbers, menus, opening hours, recording and the rules
for calling out. Calls run on your own account with a phone provider, Twilio or Telnyx, which bills you directly.

In the menus and on its screens, Cape is called **Phone** and Fennec, the CRM, is called **Customers**. They are the
same apps: Cape and Fennec are their names on the server, in Foxden Admin's **Products** page and in these docs.

## Who uses it

Cape has three levels. The rail shows each person the pages their level needs.

| Level | What they do |
|---|---|
| **Can use** | Take and make calls on **Phone**, look back on **Calls**, keep **Contacts**, work **Follow-ups** and **Call lists**, read their own figures on **Statistics**, and play recordings of their own calls. |
| **Team lead** | Everything above, plus **Team** (the live board: waiting callers, listening in, what needs attention) and the team's figures on **Statistics**. Sees and plays every call, and archives and restores contacts. |
| **Can manage** | Everything above, plus **Settings**: numbers, opening hours, calling rules, recording and AI, phone provider and people. Uploads call lists and says how each is called. Downloads the figures. |

On the **People** screen the three levels read **Agent**, **Team lead** and **Manager**. When Foxden Admin manages
Cape's people, the level each person holds there is their level in Cape.

## The main ideas

**The phone provider.** One server uses one provider: Twilio, unless the server is switched to Telnyx. Your numbers
live on that account; Cape connects them and answers their calls.

**A number** is one of your phone numbers. Each has a name your team sees when it rings, the words they answer with,
what happens when someone calls (straight to the queue, depending on opening hours, or a menu of up to five choices),
and the messages callers hear.

**The queue.** Every person who is available is offered every waiting caller. A caller who waits longer than the queue
allows goes to voicemail, and so does a caller who rings while nobody is signed in.

**Opening hours.** One weekly calendar for the whole centre, with public holidays and dated days off. Outside them,
callers hear the closed message and can leave a voicemail. Opening hours decide when callers reach you; they limit the
calls your team makes only where the strict rules below apply.

**After the call.** When a call ends, the person who took it chooses what happened, can add a note, can book a callback,
and can record that the caller asked not to be called again. One button saves it all.

**Follow-ups** holds the centre's missed calls and voicemails, for anyone to take and call back, and the callbacks booked
after calls.

**Contacts** are the people your centre saves with their numbers. A saved name shows wherever their number shows.

**Call lists** are lists of people a manager uploads for the team to work through, one person at a time, or with
**Auto-dial** calling the next person for you.

## Calling out: the limits

Every outbound call is checked against Cape's rules right before it is dialled, and a refused call says which rule
stopped it and what to do.

**A call you make yourself goes to any number.** Out of the box, a call placed from **Make a call**, a contact, a past
call or a follow-up may go to any valid number in a country your team may call. Cape asks no reason for the call, needs
no earlier call or customer record, and places it at any time of day, inside opening hours or not.

A manager who needs the strict rules (a regulated outsourcer, for example) switches off **Agents can call any number**
under **Settings**, **Calling rules**, **Who can your team call?**. With it off, every call needs a **Reason for the
call** that Cape checks, and keeps to the hours below.

These rules apply to every call, whatever that switch says:

- **Outbound calling is off** for the whole server until whoever runs it switches it on; see
  [Running Cape](/self-host/running-cape).
- **Calls go to one country only** out of the box: the company's, as set in Admin when Cape was first opened, or South
  Africa where none was. A person who can manage Cape allows other countries under
  **Countries your team can call**, on the same card. On Twilio, the provider account must also allow each country.
- **The home country** starts as that same country, and is set under **Home country** on the same card. A number
  typed without its country code is read as a number there, and sales calls go only there.
- **Premium-rate numbers** are never called. Shared-cost and personal numbers are called only when **Also call
  special-rate numbers** is on.
- **The do-not-call list** (Cape's own, and Fennec's when Cape is linked to it) is checked, and so are the **Spending
  limits**: calls at once, calls a day, and a daily budget that each call sets aside before it is dialled.
- On **Telnyx**, Cape's outbound profile carries only its own countries, calls at once, daily spend and dearest price
  a minute, and Telnyx refuses anything past them. Out of the box: the United States, South Africa, the United Arab
  Emirates and the United Kingdom; 3 calls at once; USD 25 a day; USD 0.50 a minute. A person who can manage Cape
  changes them under **Settings**, **Calling rules**, **Telnyx limits**, then selects **Repair** on the
  **Outbound profile** under **Settings**, **Phone provider**.

Sales calls, call lists and campaigns keep every rule below, and so does every call while **Agents can call any
number** is off:

- **Kinds of call.** With the switch off, each call has a reason: **Calling someone back** (they called you in the last
  30 days), **Call to an existing customer** (an existing customer, or they called in the last 90 days) or **Sales call**. Out of the
  box, everyone may make the first two and nobody may make sales calls.
- **Opening hours.** The call goes out only inside your opening hours, and not at all until they are saved.
- **Hours in the time of the person called.** This rule is for call lists and campaigns, and for every call while the
  switch is off. A call a person makes themselves, a sales call included, is not held to it while the switch is on.
  While the home country is South Africa, calls to numbers outside South Africa go out only Monday to Friday 08:00 to
  20:00 and Saturday 09:00 to 13:00, in the time of the person called. In a country with several time zones, it is
  enough that one of them is inside those hours. With another home country, these calls all keep to those hours in
  the time of the person called, South African numbers included. Cape refuses calls to a country whose time zone it does
  not know.
- **Sales calls** go only to numbers in the home country, and only to someone who agreed to sales calls on an earlier
  recorded call, or to an existing customer whose number has been checked against the national opt-out register. A
  recorded "no" always stops them. To a South African number they go only Monday to Friday 08:00 to 20:00 and Saturday
  09:00 to 13:00 (never on Sundays or public holidays, and no new call in the last 5 minutes), as South African law
  says. A campaign set to keep the legal sales hours holds its calls of any kind to South African numbers to the same
  hours. Cape applies no country-specific sales hours outside South Africa: check your own country's rules.

## Recordings and transcripts

- **Recording** is on for every number out of the box. Callers on inbound calls hear a notice ("This call may be
  recorded for quality and training.", which you can change or switch off). Outbound calls carry no spoken notice.
- **Where recordings are kept.** Cape copies each recording from the phone provider to your server. On a Foxden
  install the provider keeps its own copy too; whoever runs the server can set Cape to delete the provider's copy once
  it is imported. Recordings are kept on your server for 365 days by default (30 to 3,650), then deleted.
- **Recordings are not backed up** by Cape's nightly backup. Whoever runs the server sets up a separate copy; see
  [Running Cape](/self-host/running-cape).
- **Pausing.** The person on the call can pause recording while a caller reads out card details. A recording made during
  a pause that Cape could not confirm is held for review, and only someone who can manage Cape can release it.
- **Transcripts and summaries** are made after the call by AI through Foxden Admin, in English only. They are on from
  the first day when Admin was connected as Cape was set up, and off anywhere else until someone who can manage Cape
  switches **Write a transcript of each call** on under **Settings**, **Recording and AI**. Either way, no call goes to AI while
  Admin's AI is not connected, or while the provider's copies are deleted and recordings are not backed up off the
  server. Runs of 9 or more digits are taken out of transcripts by default.

## Limits

- Cape sends no email. Invitations are links you hand over yourself.
- Updates are never automatic: an update restarts Cape and cuts calls in progress, so update when nobody is on a call.
- The microphone needs Cape to be served over `https`.

With Swift linked, an outreach sequence can put people on Cape's call lists. Cape asks Swift before each of those calls whether the person is still in the sequence.

A call that ends or is wrapped up can start an automation in Sechura.

## Pages in this section

- [Take your first call](/apps/cape/get-started): go available and answer.
- [Take and make calls](/apps/cape/take-and-make-calls): the guide for people who take calls.
- [Keep contacts](/apps/cape/contacts): save people and their numbers, and call them.
- [Work through a call list](/apps/cape/call-lists): call the people on a list, one at a time or with Auto-dial.
- [Run the team](/apps/cape/run-the-team): the guide for team leads.
- [Read your statistics](/apps/cape/read-reports): your own figures, the team's, and downloads.
- [Set up Cape for your team](/apps/cape/set-up-for-your-team): provider, numbers, queue, hours, people, recording and
  calling rules.

Running the server is in [Running Cape](/self-host/running-cape), and the settings in Cape's `.env` file on the server
are listed in [Cape settings](/reference/settings/cape).
