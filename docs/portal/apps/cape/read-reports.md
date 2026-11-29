---
title: Read Cape's reports
type: task
order: 40
who: Team lead
mode: both
---

# Read Cape's reports

This page lets you read how your call centre is doing: how fast calls in are answered, how many callers gave up, how each
person's calls went, and what came of calls out. It also shows how to export the figures.

## Before you start

- You are a **Team lead** or you can manage Cape. **Reports** is in your rail.
- Team leads see today's figures. Choosing other days and exporting need the manage level.

## Choose what to report

1. Open **Reports**. The figures are read again every 15 seconds; they turn grey once they are a minute old.
2. If you can manage Cape, choose the **Period**: **Today**, **This week** or **Custom range**.
3. For a custom range, pick the **From** and **To** days, then select **Show**.
4. If you have more than one line, choose one under **Line**, or **All lines**.

Times are in the centre's own time zone, the one set under **Settings**, **Hours**.

## Read the service figures

**Service at a glance** sums up calls in for the period:

| Figure | What it counts |
|---|---|
| **Service level** | Calls answered within the queue's target time, out of every call that left the queue, leaving out callers who hung up very quickly (under the short-abandon time). Under it: calls unserved, because they timed out, found nobody signed in, or left in a way Cape could not see. |
| **Answered** | Calls answered, out of every call that left the queue. |
| **Abandoned** | Callers who hung up after waiting at least the short-abandon time, and their rate out of those answered and abandoned. |
| **Missed** | Callers nobody took. |

The target time (20 seconds out of the box) and the short-abandon time (5 seconds) are set under **Settings**, **Queue**;
a change applies to new calls only. A figure that rests on a wait Cape could only bound is marked **At least** or **at
most**: the truth can only be better than shown. The foot of the page says how each figure is counted; people who can
manage Cape also see **Definitions and counting rules** there.

Below it:

- **Waits and messages**: **Average answer**, **Longest wait**, **Short abandons** and **Voicemails**.
- **Calls through the day** (for one day) or **Calls by day** (for several): calls by the 15-minute slot or the day they
  left the queue. A shaded column is a slot outside the line's hours.
- **Worklist**: how many voicemails and missed calls were cleared and added, and how long they took to clear.
- **Agents**: each person's calls, talk time, hold time and wrap-up time, and the worklist items they cleared.
- **By line**, for people who can manage Cape: the same figures for each line.

## Read the outbound figures

**Outbound** covers calls out for the period, by person, by campaign and, over several days, by day. Narrow it with
**Campaign** and **Agent**.

- **Outbound calls** splits attempts into calls not dialled (refused by a rule), not connected, and connected.
- **Connects** and **Connect rate**: calls answered with your colleague on the line. **Contacts** and **Contact rate**:
  connects whose wrap-up outcome counts as reaching the person (a voicemail machine or a wrong number is a connect, not
  a contact).
- **Outcomes of the connects**: the wrap-up outcomes chosen on answered calls.

## Read call quality

**Call quality** shows the last 14 days by phone provider, so days on Twilio and days on Telnyx read side by side. For
each provider it gives the calls **Rated** at wrap-up, their **Average** out of 5, how many were **Rated 1 or 2**, and
how many ticked each problem (**Muffled**, **Delay**, **Echo**, **Cut out**, **Noise**, **Too quiet**). Beside them are
the figures the agents' browsers measured: **Measured** calls, **Jitter**, **Round trip** and **Made up**, the share
of the caller's sound the browser had to fill in for missing audio. These are medians over the calls. Where no call
was rated or measured, the page says so.

## Export the figures

If you can manage Cape:

- Select **Export CSV** at the top of **Reports** for calls in: one row per 15-minute slot, by line and queue, with every
  rate as its two counts.
- Select **Export outbound CSV** under **Outbound** for calls out, by day, person, campaign and outcome.

Every export is recorded in Cape's **Activity log**.

## Troubleshooting

### Mixed definitions

The period spans a change to the target time or the short-abandon time. Each call is counted under the setting it met;
the foot of the page says how many calls were counted under each.

### The figures stopped updating

The figures turn grey once they are a minute old, and the page says how old they are. Cape keeps reading them again,
and when the reports are behind the calls they catch up on their own. If they stay grey, Cape may be restarting; reload
the page in a minute.
