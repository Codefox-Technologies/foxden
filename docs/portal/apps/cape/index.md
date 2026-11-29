---
title: Cape, the call centre
type: concept
order: 60
who: Everyone
mode: both
---

# Cape, the call centre

Cape is a call centre in the browser. Your team answers and places phone calls from a softphone in Cape, team leads watch
and help live, and the people who manage Cape set up the numbers, menus, hours, recording and the rules for calling out.
Calls run on your own account with a phone provider, Twilio or Telnyx, which bills you directly.

## Who uses it

Cape has three levels. The rail and the screens show each person what their level needs.

| Level | What they do |
|---|---|
| **Can use** | Take and make calls in the **Console** and **Dialer**, wrap calls up, work the **Worklist** and their callbacks, and play recordings of their own calls. |
| **Team lead** | Everything above, plus **Team** (the live board: waiting callers, listening in, alerts) and **Reports**. Sees and plays every call. |
| **Can manage** | Everything above, plus **Settings**: provider, numbers, queue, hours, people, recording, outbound calling, AI. Exports reports. |

When Foxden Admin manages Cape's people, the level each person holds there is their level in Cape.

## The main ideas

**The phone provider.** One server uses one provider: Twilio, unless the server is switched to Telnyx. Your numbers
live on that account; Cape attaches them and answers their calls.

**A line** is one of your phone numbers. Each line has a brand name and a greeting the person answering reads, a menu
(straight to the queue, open or closed by hours, or a menu of up to five keys), and the recorded or spoken messages
callers hear.

**The queue.** Every person who is available is offered every waiting caller. A caller who waits longer than the queue
allows goes to voicemail, and so does a caller who rings while nobody is signed in. Cape has one queue.

**Hours.** One weekly calendar for the whole centre, with holidays and dated exceptions. Outside hours, callers go to
voicemail.

**Wrap-up.** After each call, the person who took it picks an outcome, can add a short note, can book a callback, and can
record that the caller asked not to be called again.

**The worklist** holds voicemails and missed calls for the whole centre, oldest first, for anyone to claim and call back.

## Calling out: the limits

Every outbound call is checked against a list of rules right before it is dialled, and a refused call says which rule
stopped it. Out of the box:

- **Outbound calling is off** for the whole server until whoever runs it switches it on; see
  [Running Cape](/self-host/running-cape).
- **Calls go to South African numbers only.** A person who can manage Cape can allow other countries under **Settings**,
  **Calling**, **Where calls may go**. On Twilio, the provider account must also allow each country.
- **The home country** is South Africa out of the box, and is set under **Settings**, **Calling**, **Where calls may
  go**. A number typed without its country code is read as a number there, and sales calls go only there.
- **Hours in the time of the person called.** While the home country is South Africa, calls to numbers outside South
  Africa go out only Monday to Friday 08:00 to 20:00 and Saturday 09:00 to 13:00, in the time of the person called (in
  every time zone of a country that has several). With another home country, every call, of every kind and to South
  African numbers too, keeps to those hours in the time of the person called. Cape refuses calls to a country whose time
  zone it does not know.
- **Calls go out only within your line's hours.** Until hours are saved, calls in are answered at any time and no call
  goes out.
- **Kinds of call.** Each call is **Returning a call** (they called you in the last 30 days), **Service** (an existing
  customer, or they called in the last 90 days) or **Sales**. Out of the box, everyone may make the first two and nobody
  may make sales calls.
- **Sales calls** go only to numbers in the home country, and only to someone recorded agreeing to sales calls on an
  earlier recorded call. To a South African number they go only Monday to Friday 08:00 to 20:00 and Saturday 09:00 to
  13:00 (never on Sundays or public holidays, and no new call in the last 5 minutes), as South African law says. A
  campaign set to **South African marketing hours** holds its calls of any kind to South African numbers to the same
  hours. Cape applies no country-specific marketing-hours rules outside South Africa: with another home country, a
  sales call keeps to the line's hours and to the hours above in the time of the person called. Check your own
  country's rules.
- **Premium-rate numbers** are never called. Other special-rate numbers are called only when allowed.
- **A daily call budget** is set aside for each call before it is dialled, and do-not-call lists (Cape's own, and
  Fennec's when Cape is linked to it) are checked.
- On **Telnyx**, Cape's outbound profile carries only its own countries, calls at once, daily spend and dearest rate a
  minute, and Telnyx refuses anything past them. Out of the box: the United States, South Africa, the United Arab
  Emirates and the United Kingdom; 3 calls at once; USD 25 a day; USD 0.50 a minute. A person who can manage Cape
  changes them under **Settings**, **Calling**, **Telnyx outbound profile**, then repairs the **Outbound profile** on
  **Provider**.

## Recordings and transcripts

- **Recording** is on for every line out of the box. Callers on inbound calls hear a notice ("This call may be recorded
  for quality and training.", which you can change or switch off). Outbound calls carry no spoken notice.
- **Where recordings are kept.** Cape copies each recording from the phone provider to your server. On a Foxden
  install the provider keeps its own copy too; whoever runs the server can set Cape to delete the provider's copy once
  it is imported. Recordings are kept on your server for 365 days by default (30 to 3,650), then deleted.
- **Recordings are not backed up** by Cape's nightly backup. Whoever runs the server sets up a separate copy; see
  [Running Cape](/self-host/running-cape).
- **Pausing.** The person on the call can pause recording while a caller reads out card details. A recording made during
  a pause that Cape could not confirm is held for review, and only someone who can manage Cape can release it.
- **Transcripts and summaries** are made after the call by AI through Foxden Admin, in English only. They are on from
  the first day when Admin was connected as Cape was set up, and off anywhere else until someone who can manage Cape
  switches **Transcribe calls** on under **Settings**, **AI**. Either way, no call goes to AI while Admin's AI is not
  connected, or while the server is set to delete the provider's copies of recordings. Runs of 9 or more digits are
  taken out of transcripts by default.

## Limits

- Cape sends no email. Invitations are links you hand over yourself.
- Updates are never automatic: an update restarts Cape and cuts calls in progress, so update when nobody is on a call.
- The microphone needs Cape to be served over `https`.

## Pages in this section

- [Take your first call](/apps/cape/get-started): go available and answer.
- [Take and make calls](/apps/cape/take-and-make-calls): the guide for people who take calls.
- [Run the team](/apps/cape/run-the-team): the guide for team leads.
- [Read Cape's reports](/apps/cape/read-reports): service figures, outbound figures and exports.
- [Set up Cape for your team](/apps/cape/set-up-for-your-team): provider, numbers, queue, hours, people and recording.

Running the server is in [Running Cape](/self-host/running-cape), and the server settings the installer knows are
listed in [Cape settings](/reference/settings/cape).
