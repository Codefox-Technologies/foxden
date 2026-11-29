---
title: Read a meeting
type: task
order: 30
who: Can use
mode: both
needs: AI in Foxden Admin, for written notes and Ask
---

# Read a meeting

This page shows you what Arctic keeps from a call and how to work with it: the notes, the summary and action items, the
transcript, the recording, and answers to your own questions.

## Find a meeting

- **Schedule** lists your meetings by date, with **Now** at the point you are in. Filter it by **Owner**, **With**,
  **Platform** or **Archive**.
- **Calendar** shows the same meetings on a calendar.
- **Contacts** lists everyone you have met, by company.
- The search box finds meetings by title, summary, topics, notes, people and chat, and words in the transcript. Type `@`
  to look for a person and `#` for a meeting.

You see a meeting when it is shared with you, your company or the people who manage Arctic (if you are one of them),
or when you were invited to it or added to it.

Search finds fewer: meetings shared with your company, with the people who manage Arctic (if you are one of them), and
your own. A meeting you can open only because you were invited or added does not show up in search: find it in
**Schedule** or **Calendar**. Words in the transcript match only as whole words; other words match from their start.

## Read an imported meeting

A meeting made by [Import recordings](/apps/arctic/import-recordings) reads like any other, with these differences:

- While it imports, a banner shows the step (**Uploading**, **Waiting to start**, **Downloading**, **Converting** or
  **Transcribing**) and says the transcript and notes appear when it finishes.
- If it fails, the banner reads **Import failed** with the reason and a **Retry** button.
- The header reads "Imported" and the source, such as "Imported · Google Drive". A quiet line under it, such as
  "Imported from YouTube", says where the recording came from. For a Drive or link import it carries **Open original**.
  An uploaded file has no link, and Arctic keeps no copy to play.
- The notetaker's controls, such as **Rejoin** and **Stop bot**, are not drawn: there was no call.
- The transcript has one speaker, **Speaker**. Rename it as described below.

## Read the notes

The **Notes** tab holds notes AI wrote from the transcript. They are marked **Machine generated**.

1. Wait for the meeting to read **Done**. Arctic writes the notes on its own once the call ends.
2. To write them in another shape, open the menu beside **Enhance** and pick one under **Write the notes as**: **Standard notes**,
   **One-to-one**, **Stand-up**, **Project sync**, **Sales discovery**, **Client check-in**, **Project kickoff**,
   **Retrospective** or **Interview**. Only the notes are written again.
3. If the notes are missing, select **Enhance now**.

Anyone who can see a meeting can write its first notes. Writing them again replaces them for everyone, so only the
meeting's owner can do that.

During the call, anyone in it can add a line to the notes by typing `@arctic note` and the text in the call's chat (use
the name the notetaker answers to). Arctic has no editor for typing notes on the meeting page.

## Read the summary and tick action items

The **Summary** tab holds a short version of the call, the decisions, the action items and the topics.

1. Read the action items. Each has the name and date the AI found in the call.
2. Tick an item when it is done. Ticks stay when the notes are written again.

## Read the transcript

The **Transcript** tab lists what was said, line by line, with the speaker and the time.

- **Rename a speaker**: select the speaker's name (its tip reads **Rename this speaker**) and type the right one. Every
  line by that speaker changes.
- **Name an unknown speaker**: use **Who was speaking?** on the line.
- **Corrected words** are underlined. Point at one to see what was heard. The meeting's owner can select it to undo the
  correction.
- Names and terms in your company's glossary are spelled the way the glossary says.

The transcript text itself cannot be edited.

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

Under **Settings**, **Recap email**, switch on **Email me a recap of meetings I own**, and if you want, **Also email it to
the people I invite from this workspace**. The recap goes only to people in your company, never to outside guests. It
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
