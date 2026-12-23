---
title: Read a meeting
type: task
order: 30
who: Can use
mode: both
needs: AI in Foxden Admin, for written notes and Ask
---

# Read a meeting

This page shows you what Arctic keeps from a call and how to work with it: the summary, action items and notes,
the transcript, the recording, and answers to your own questions.

## Find a meeting

- **Meetings** lists your meetings by date, with **Now** at the point you are in. Filter it by **Owner**, **With**,
  **Platform** or **Archive**. **With** finds every meeting you had with a person or a company.
- The search box finds meetings by title, summary, topics, notes, people and chat, and words in the transcript. Type `@`
  to look for a person and `#` for a meeting.

You see a meeting when it is shared with you, your company or the people who manage Arctic (if you are one of them),
or when you were invited to it or added to it.

Search finds fewer: meetings shared with your company, with the people who manage Arctic (if you are one of them), and
your own. A meeting you can open only because you were invited or added does not show up in search: find it in
**Meetings**. Words in the transcript match only as whole words; other words match from their start.

## Before a meeting with a client

When your server links Arctic to Fennec, a meeting's header names the client: their company, the opportunity and its
stage, and who owns it. Until the meeting is over, it also says what is worth knowing first: a quote or an agreement
they have not answered, what is still to do for them, and what was last said. You see it while you may open Fennec
yourself.

## Read an imported meeting

A meeting made by [Import recordings](/apps/arctic/import-recordings) reads like any other, with these differences:

- While it imports, a banner shows the step (**Uploading**, **Waiting to start**, **Converting** or **Transcribing**) and says the transcript and notes appear when it finishes.
- If it fails, the banner reads **Import failed** with the reason and a **Retry** button.
- The header reads "Imported" and where it came from, such as "Imported · Uploaded file". Arctic keeps no copy to play.
- The notetaker's controls, such as **Rejoin** and **Stop bot**, are not drawn: there was no call.
- The transcript has one speaker, **Speaker**. Rename it as described below.

## Read the notes

The **Notes** tab holds what AI wrote from the transcript, marked **Machine generated**: the summary, the action items,
the decisions, the notes, the topics and who attended.

1. Wait for the meeting to read **Done**. Arctic writes the notes on its own once the call ends.
2. To write them in another shape, open the menu beside **Enhance** and pick one under **Write the notes as**: **Standard notes**,
   **One-to-one**, **Stand-up**, **Project sync**, **Sales discovery**, **Client check-in**, **Project kickoff**,
   **Retrospective** or **Interview**. Only the notes are written again.
3. If the notes are missing, select **Enhance now**.
4. Tick an action item when it is done. Each has the name and date the AI found in the call, and ticks stay when the
   notes are written again.

Anyone who can see a meeting can write its first notes. Writing them again replaces them for everyone, so only the
meeting's owner can do that.

During the call, anyone in it can add a line to the notes by typing `@arctic note` and the text in the call's chat (use
the name the notetaker answers to). Arctic has no editor for typing notes on the meeting page.

### Put the action items on a board

Where Sechura is connected, **Add to Work** beside **Action items** puts them on a board you can add records to.

1. Select **Add to Work**. Your side's open items are chosen; the ones the notes gave to a guest are not.
2. Choose the **Board**. When the guests' company has a board of its own, that board is chosen for you.
3. Select **Add items**.

Each item keeps the person it was given to and its due date, where the board has a place for them. It then shows
**In Work** here. Finish it on the board, and it is ticked off in the meeting too. Everybody on the board can read these
items, also when the meeting is private; the meeting itself stays closed to them.

## Read the transcript

The **Transcript** tab lists what was said, line by line, with the speaker and the time.

- **Rename a speaker**: select the speaker's name (its tip reads **Rename this speaker**) and type the right one. Every
  line by that speaker changes.
- **Name an unknown speaker**: use **Who was speaking?** on the line.
- **Corrected words** are underlined. Point at one to see what was heard. The meeting's owner can select it to undo the
  correction.
- Names and terms in your company's glossary are spelled the way the glossary says.

The transcript text itself cannot be edited.

## Get an Arabic transcript

Arctic's usual transcription hears 25 languages, but not Arabic. When the people in a call spoke Arabic, the meeting's
owner can have the transcript written again with Arctic's Arabic model:

1. Open the meeting once the call has ended.
2. Select **Arabic transcript**.
3. Read what it replaces and select **Write in Arabic**.

The transcript is replaced for everyone who can see the meeting, then the notes and summary are written again from it.
An hour-long call takes about 20 minutes; the button reads **Writing in Arabic…** until it is done. English spoken in
the same call stays English.

The button appears only when someone who manages Arctic has turned on **Arabic transcripts** (see
[Set up Arctic for your team](/apps/arctic/set-up-for-your-team#offer-arabic-transcripts)), and only for a day after
the call: that is how long Arctic keeps a call's audio. An imported recording has no audio left after it is
transcribed, so choose Arabic when you import it (see [Import recordings](/apps/arctic/import-recordings#choose-the-language)).
If the Arabic transcript fails, the transcript and notes stay as they were.

## Watch the recording and read the chat

- **Recording** appears only when the call was recorded on video. Video is off unless your server switches it on,
  someone in the call types `@arctic start recording`, or someone selects **Record** on the meeting page during the
  call.
- **Chat** appears when people wrote in the call's chat. Messages to the notetaker and its own replies are not kept.

## Ask about the meeting

1. Open the **Ask** tab.
2. Type a question, such as "What did we agree about the launch date?".

The answer comes from the transcript and the notes, and from the summaries of up to 3 earlier meetings in the same
series that you can open. Without AI, Ask shows the transcript lines that match your words.

## Remove something for everyone

The meeting's owner can remove a transcript line, a line of the notes, the short summary, a decision, a topic or an
action item.

1. Point at the part. A remove button appears beside it (marked beta).
2. Select it. It changes to **Remove?**.
3. Select **Remove?** within a few seconds. The part is deleted for everyone and cannot be brought back.

Writing the notes again later can bring a removed note back if the transcript still holds it, so remove the transcript
lines too.

## Get a recap by email

Open the bell and choose **Notification settings**. Under Arctic, switch on **Recap by email**, and if you want, **Recap to
the people you invite**. The recap goes only to people in your company, never to outside guests. It
needs email to be set up on the server.

## Troubleshooting

### Nothing to enhance yet

The meeting has no transcript, or too little of one to write notes from. Arctic needs at least 200 characters of
transcript.

### The notes say "Written locally, without AI"

Arctic is not connected to Foxden Admin, so the notes were written on your server without a model. Ask whoever runs
the server to connect Arctic to Admin, and your Owner to set up AI there (see
[Turn on AI and watch what it costs](/run-your-company/ai)). Then the meeting's owner selects **Enhance** to write the
notes again.

### AI is switched off for Arctic

Your Owner switched AI off for Arctic in Admin. The transcript is unaffected. Ask them to switch it back on under
**Workspace** › **AI**. Arctic's message calls that page **Usage**; in Admin it is **AI**.
