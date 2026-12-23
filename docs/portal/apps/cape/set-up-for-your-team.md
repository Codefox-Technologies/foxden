---
title: Set up Cape for your team
type: task
order: 50
who: Can manage
mode: both
---

# Set up Cape for your team

This page takes someone who can manage Cape from a fresh install to a centre that takes calls: the phone provider and
numbers, what callers hear, opening hours, people, recording, calling out, call lists and AI.

## Before you start

- You can manage Cape. On a server where Foxden Admin is connected, the Owner gives you that level in Admin. On a server
  where Cape runs alone, the first account is made with the setup link that whoever runs the server holds; see
  [Running Cape](/self-host/running-cape).
- You have an account with Twilio or Telnyx. Cape uses one at a time: Twilio, until you switch it to
  Telnyx. Calls are billed to that account.

## See what is left to do

Open **Settings**. Its menu has the company's settings under **Workspace** and the installation's under **Server**. The
first screen, **Numbers**, starts with **Still to set up** while something is missing before your team can take calls,
in order, each with a button that opens the screen that does it: **Connect your phone account**, **Choose your home
country**, **Set your opening hours** and **Invite your team**. A step leaves the list once it is done, and the list goes
with the last one. A saved setting only says the screen is filled in; only a real call proves the whole path.

## Connect the phone provider

**Twilio** is set in the server's settings, not on a screen in Phone:

1. Open **Settings**, then **Phone provider**, and select **Set up Twilio**. Under **Connect your Twilio account**, the
   page shows the addresses to enter in Twilio: **Calling app**, **Status callback** and **Headset check**.
2. In the Twilio Console, make a Standard API key and two TwiML Apps, one your team answers with and one for the headset
   check, with those addresses.
3. Set six values on the server: the account and its auth token, the API key and its secret, and the two apps. With
   Admin connected, the Owner sets them in Admin under **Server**, **Products**, **Cape** and presses **Restart**.
   Otherwise whoever runs the server sets them; see [Running Cape](/self-host/running-cape).
   If your Twilio account is homed in Ireland or Australia, also set `CAPE_TWILIO_REGION` to `ie1` or `au1`, and make the
   API key and the two apps in that region: Twilio's keys work in one region only. Left blank, Cape uses US1.
4. In the Twilio Console, under Voice geo permissions, allow every country you will call. Twilio refuses calls to any
   other.
5. Set up the **Outage message**, what callers hear if Phone is down: a short apology, then a voicemail that Phone picks up
   once it is back. On **Phone provider**, open the Twilio account's numbers (**Connect a number** or **Add a number**)
   and select **Set up the outage message**. The page shows two short TwiML Bins to paste
   into the Twilio Console (**TwiML Bins**, then create a Bin), one after the other, each with a copy button. Paste each
   Bin's URL back into the page under **Bin 1 URL** and **Bin 2 URL**. Phone saves the second one and sets it on every
   number connected to Phone, and on every number you connect later. The Bins live in your Twilio account, so they keep
   working while the server is off.

**Telnyx** is connected on the **Phone provider** screen itself:

1. Open **Settings**, then **Phone provider**, and select **Set up Telnyx**.
2. Under **Connect your Telnyx account**, paste the **API key** and the **Public key** from Telnyx Mission Control. The
   page says where each one is, and asks for the **Account ID** only when Telnyx does not return it.
3. Select **Verify and save**. Phone checks the account with Telnyx and finds the calling apps for this server.
4. If Telnyx already carries your calls, the page reads **Account saved. Phone will use it as soon as current calls
   finish.** If Twilio does, connect a number under Telnyx, then select **Switch to Telnyx**.

Phone only changes Telnyx resources it created. If one drifts, select **Repair** under **What Phone keeps on your Telnyx
account**.

## Add numbers

Numbers are connected on **Phone provider**, under **Numbers on your account**:

- **Telnyx**: under **Buy a number**, search by **Country** and **Area code**, select **Buy…**, then type the number to confirm. The number
  is paid from your Telnyx balance at Telnyx's price and is connected to Phone straight away. Numbers in a country that needs
  identity documents, South Africa among them, are ordered in Mission Control; select **Connect to Phone** once they
  appear under **Numbers on your account**.
- **Twilio**: buy the number in the Twilio Console, reload the page, then select **Connect to Phone** under **Numbers on
  your account**. For a number that already answers somewhere else, select **Move to Phone**, then **Yes, move it**.

## Set what callers hear

1. Open **Settings**. On **Numbers**, choose a number.
2. Set its **Name** (the company or brand the caller rang) and **How to answer** (the words your team says when they pick
   up). **What your team sees when it rings** shows both as you type.
3. Under **When someone calls**, choose **Straight to the queue**, **Depends on opening hours**, or **A menu: press 1 to
   5**, a menu of up to five choices, each leading to the queue or to voicemail.
4. Under **What callers hear**, set the messages: each is read by the standard phone voice, by an AI voice through Admin,
   or is a recording you upload (WAV or MP3, up to 5 MB and 60 seconds).
5. Leave **Record calls on this number** and **Send this number’s calls to AI** on, or switch them off for this number.

Whatever you choose, callers who ring outside your opening hours, or while nobody is signed in, go to voicemail.

## Set opening hours and how long callers wait

Under **Opening hours**:

1. Under **When are you open?**, set the **Time zone** and the **Weekly hours**. A day with no hours is closed; add a
   second time range for a split shift.
2. Save. Until you save the hours, calls in are answered at any time of day.
3. Under **Public holidays**, choose the **Holiday list** the centre closes on: South Africa, the United Kingdom (England
   and Wales), the United States (federal) or the United Arab Emirates. The UAE's Islamic holidays are expected dates;
   when one moves, add it as a day off.
4. Under **Days off and special hours**, select **Add a day** for a date that does not follow the week: closed all day or
   open all day.

Under **Waiting and notes**, at the foot of the page:

- **Longest wait (seconds)**: 30 to 600 (120 out of the box), then the caller goes to voicemail.
- **Time for notes after a call (seconds)**: 30 to 1,800 (300 out of the box) before the next call reaches the person.

A voicemail can be 120 seconds long, a call answered within 20 seconds counts as **Answered in time** on **Statistics**,
and someone who misses 2 calls in a row is set to Away. A server where these were changed before keeps its own values.

## Invite people

With Admin connected and managing Cape's people, people and their levels are set in Admin; see
[Give people access to the apps](/run-your-company/people). Otherwise:

1. Open **Settings**, then **People**.
2. Select **Invite someone**.
3. Enter the **Email** and choose the **Role**: **Agent** (takes and makes calls), **Team lead** (also watches the team
   live and helps on calls) or **Manager** (also changes these settings).
4. Select **Create invite link**.
5. Copy the link and send it yourself. Cape sends no email. The link is shown once and works once, for 7 days; **New
   invite link** on the person's row makes another.

## Set recording

Under **Recording and AI**:

- **What is recorded**: **Record calls**, **Tell callers their call is recorded** and **What callers hear**. Each number
  also has its own switch under **Numbers**. Voicemails are always kept.
- **How long recordings are kept**: **Keep recordings for (days)**, 30 to 3,650 (365 out of the box).
- **Pausing for card details**: **Remind after (seconds)** (180 out of the box), after which someone who paused the
  recording is reminded and their team lead told.
- **Listening in without telling the agent**: out of the box, an agent is told when a team lead listens in. To allow
  **Don’t tell the agent**, you write down how the agents were told, in writing, that a lead may listen without telling
  them. **Coach** and **Join the call** always tell the agent.

You run Cape, so the law on recording and on calling people is yours to follow, where you are and where the people you
speak to are: whether someone must be told they are recorded, whether they must agree, and when you may call them. See
[Self-host](/self-host/#you-are-the-operator).

Recordings are not in Cape's nightly backup. Whoever runs the server should copy them off the server; see
[Running Cape](/self-host/running-cape).

## Allow calling out

1. Ask whoever runs the server to switch outbound calling on. Until then, every call out is refused. **Can your team
   call out?**, at the top of **Settings**, **Calling rules**, says what is still missing.
2. Under **Who can your team call?**:
   - Leave **Agents can call any number** on to let your team call any valid number they type or pick, with no reason
     asked and at any time. Switch it off for the strict rules: each call then needs a reason Cape checks, and goes out
     only in opening hours.
   - Choose the **Home country** and the **Countries your team can call**. A new Cape starts with the company's country
     from Admin, or South Africa where none is set there. A number typed without its country code is read in the home
     country, and sales calls go only there.
   - Choose whether to **Also call special-rate numbers**, and the **Number to call from** when none of yours is in the
     person's country.
3. Under **What kinds of call may each role make?**, tick the kinds for **Agents** and for **Leads and managers**:
   **Calling someone back**, **Calls to existing customers** and **Sales calls**. Sales calls are off for everyone until
   you switch them on here. **Make a call** names these **Calling someone back**, **Call to an existing customer** and **Sales call**.
4. Under **Spending limits**, set the **Daily budget (USD)** (50 out of the box), **Calls at once**, **Calls a day**
   (1,000), the **Longest call (minutes)** and **All calls together, a day (USD)**. A call that would go over a limit is
   not placed, and the agent is told which limit stopped it.
5. On Telnyx, when Telnyx itself blocks a country you chose or its own daily limit is too low, **Can your team call
   out?** offers a button that changes it on Telnyx for you. **Telnyx limits**, at the foot of the page, sets its **Calls
   at once** (3 out of the box), its **Spend a day (USD)** and its **Dearest price a minute (USD)**; then open **Phone
   provider** and select **Repair** on **Outbound profile**: Telnyx keeps the old limits until you do.
6. On the **Customers and consent** tab, select **Add a customer** for each existing customer, with the **Customer
   reference** that proves it. The same table shows what each person said about sales calls, as agents recorded it.

Add numbers that must never be called on the **Do not call** tab. The outside numbers people may transfer callers to are
under **Numbers**, **Passing a call outside** (**Add outside number**, with a **Time limit (minutes)**). The rules every call out passes are on
[Cape, the call centre](/apps/cape/#calling-out-the-limits).

## Prepare call lists

Call lists are not a setting: they are on **Call lists**, in the rail.

1. Open **Call lists**, select **Upload a list** and drop a spreadsheet (CSV, TSV or Excel `.xlsx` with a header row).
2. Under **Columns**, say which column holds the name and which hold the phone numbers, and which other columns to
   show agents.
3. Under **What it is for**, choose the reason for the calls and, for sales, who may be called. Choose the number to
   call from, then select **Check the list**. Cape checks every row and leaves out any it cannot call, saying why;
   **Download the rows with problems** gives them back to you.
4. Agents can call the list now, each person once, one at a time. To try people again, or to have Cape dial for the
   agent, open the list and, under **How it is called**, choose **One at a time** or **Auto-dial**, how many tries each
   person gets, the number to call from and the outcomes agents choose from, then select **Save and start**.

You can pause a list, or finish it, from the same place. Agents work through the lists on the same page; see
[Work through a call list](/apps/cape/call-lists). The outcomes come from **Settings**, **Calling rules**, **Call
outcomes**: the two standard sets cannot change, so select **New set** to start from a copy.

## Switch on transcripts and summaries

Where Admin was connected when Cape was set up, these are on from the first day; check them here. Anywhere else they are
off until you switch them on.

1. Open **Settings**, then **Recording and AI**. The checks beside **Transcripts and summaries** say what is missing.
2. Under **Transcripts and summaries**, switch on **Write a transcript of each call**.
3. Switch on **Summarise each call** if you want summaries and suggested outcomes.
4. Keep **Take card and ID numbers out of transcripts** on: runs of 9 or more digits are taken out before a transcript
   is saved.
5. Add **Words to expect**: names your calls often contain, separated by commas, so they are spelled as written.
6. Save.
7. Add numbers under **Numbers never sent to AI** for callers whose calls must never be transcribed.

A call goes to AI only when transcripts are on and its number's **Send this number’s calls to AI** is on too. Transcripts are made through Admin's AI, in English only.

## Make a test call

1. Have someone go available on the **Phone** page.
2. Call one of your numbers from an ordinary phone.
3. Check that you hear the greeting, that the call rings on the Phone page, and that the recording appears under
   **Calls**.

## Troubleshooting

### AI can’t be switched on: recordings aren’t backed up off this server

Cape lets AI on only while the phone provider keeps its own copies of recordings, or while recordings are backed up off
the server. A Foxden install keeps the provider's copies out of the box; if whoever runs the server set Cape to delete
them, ask them to set it back (`CAPE_PROVIDER_RECORDING_DELETE=off`) or to back the recordings up; see
[Running Cape](/self-host/running-cape).

### The provider change did nothing

A Twilio account set on the server is read when Cape starts: have Cape restarted. A Telnyx account saved under **Phone
provider** is used as soon as current calls finish.

### Recording is on, but calls are not recorded

Each number has its own **Record calls on this number** switch. Check it under **Numbers**.

### No opening hours are saved, so this call can’t go out yet.

With the strict rules on, and for call lists and campaigns, no call goes out until opening hours are saved. Save the
weekly hours under **Opening hours**, or switch on **Agents can call any number** under **Calling rules** for the calls
agents make themselves.
