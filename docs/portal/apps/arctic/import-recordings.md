---
title: Import recordings
type: task
order: 25
who: Can use
mode: both
needs: AI in Foxden Admin, for written notes
keywords: upload, voice memo, transcribe existing video, audio file, past meeting, import
---

# Import recordings

This page lets you turn recordings you already have, such as audio files, videos and voice memos, into past meetings
in Arctic, each with a transcript and notes.

## Before you start

- You can sign in to Arctic. The notetaker is not involved: an imported recording needs no call.
- For written notes, AI is on in Foxden Admin. Without it, Arctic still writes the transcript, and writes the
  notes on the server without a model (see [Read a meeting](/apps/arctic/read-a-meeting#troubleshooting)).
- Your server allows imports: the playground turns them off, and an operator can turn them off on any server.

## Open the import dialog

Select **New meeting**, then **Import a recording**, or open the command palette and choose **Import recordings**. The
**Import recordings** dialog opens over the page you were on, with two tabs: **Upload** and **Record**. When you have
imported something in the last 7 days, **Recent imports** sits above the tabs.

You add files or recorded audio, choose the options under the tabs, then select the button at the foot. It counts what
you picked: **Import 3 recordings**.

## Upload files

1. Open the **Upload** tab.
2. Drop audio or video files on **Drop audio or video files here**, or select **Choose files**. You can add several.
3. Check the list under **Files to upload**. Remove a file you added by mistake.
4. Select the import button, such as **Import 3 recordings**.

Arctic takes common audio and video types, such as MP3, M4A, WAV, OGG, FLAC, WebM, MP4, MOV and MKV. The file's own
date becomes the meeting's date, and its name, without the extension, becomes the title.

A recording that sits in Google Drive, on YouTube or behind another link has to be downloaded first, then uploaded.

## Record audio in Arctic

Use this for an in-person meeting or a voice note.

1. Open the **Record** tab and select **Start recording**.
2. Allow the microphone when your browser asks. A timer counts the time.
3. Select **Stop** when you finish. To start again, select **Discard**.
4. Listen to the preview and change the **Name**. It starts as "Voice recording" and the date and time.
5. Select **Add to import**. The recording joins the files to upload.
6. Select the import button, such as **Import 3 recordings**.

If the browser blocks the microphone, allow it for this site in the browser's settings, then try again. Close any
other app that is using the microphone.

## Import with an AI assistant

An assistant connected to Foxden (see [Connect an AI assistant](/connect/ai-assistant)) can import for you. Ask in
plain words, such as "Import yesterday's client call from my Downloads folder into Arctic".

- **A file on your computer.** An assistant that can run commands on your computer, such as Claude Code, uploads it in
  parts, up to 5 GB. It asks Arctic for an upload address, then sends the file there. If the upload stops, asking
  again carries on from where it stopped.
- **A small file the assistant already has**, up to 18 MB. It hands the file over in one step.

The assistant can also set the title, the date, who can see the meeting and the people in it. The meetings are
yours, and everything after the upload is the same as for an import from this dialog. An upload address takes only
that one file, works for 24 hours, and stops working once the upload is complete.

## Choose who can see them

Under the tabs, **Who can see this** sets who can see every meeting in this import. It starts on **Only you** each time.
It appears only when your server has sign-in set up. Without it, the meetings take your company's default sharing. See
[Share a meeting](/apps/arctic/share-a-meeting).

## Add the people in the meeting

**People in this meeting** takes the email addresses of the people on the recordings, up to 50. It applies to every
recording in this import. Arctic uses them as the meeting's attendees: Fennec matches the meeting to contacts by them,
and the notes name speakers from them. Anything you type that is not an email address is dropped, with a line saying
which one.
Naming someone here does not let them open the meeting under **Only you**: share it with them by name afterwards.

## Choose the language

When your server offers Arabic transcripts, **Spoken language** appears. Choose **Arabic** when the people on the
recordings speak Arabic; it applies to every recording in this import. Leave **Any other language** for everything
else: Arctic recognises the language itself. An agent sends `language: "ar"` to `upload_recording`.

## Set the title and date

When you import exactly one recording, two more fields appear:

- **Title**: the name you want, instead of the recording's.
- **Date**: the day the meeting happened. Empty keeps the recording's own date. A date in the future is not accepted.

With several recordings, each keeps its own name and its own date.

## Follow the progress

After you select the import button, the dialog lists each recording and the step it is on:

| Step | What is happening |
|---|---|
| **Uploading** | Your file is going to the server, with a percentage. Arctic first shows **Waiting to upload** when several files queue. |
| **Waiting to start** | The server has it and has not begun. |
| **Converting** | The server is preparing the audio. |
| **Transcribing** | The speech is turned into text. |
| **Done** | The meeting is ready. |
| **Failed** | The reason is on the row, with **Retry**. |

Each row has **Open** to go to the meeting. The dialog reads "You can close this." Closing it keeps the work going:
uploads continue while the Arctic page stays open, and the rest runs on the server, so you can close the page once
nothing reads **Uploading**. **Import more** starts another import. Reopen the dialog and **Recent imports** shows
the last 7 days, with anything still going.

If a step fails for a reason that can pass, such as a busy server, Arctic tries once more by itself a little later.
Otherwise the row reads **Failed**. For an uploaded file, **Retry** needs no second upload for a day.

## What happens after

Arctic converts the recording, transcribes it and deletes it: the recording itself is not kept. Then, on its own:

1. It corrects the transcript, as it does for a recorded call.
2. It gives the meeting a title written from the transcript when the title was made up, such as "Voice recording" and a
   date, or a camera name like "VID_20231012". A title you typed stays.
3. It writes the notes and the summary, when AI is on. See [Read a meeting](/apps/arctic/read-a-meeting).
4. It tells Fennec and Vulpes, when the meeting is shared with everyone at your company, as it does for a recorded
   meeting. See [Put a meeting's notes on a Fennec deal](/apps/across-the-apps/meeting-notes-on-a-deal).

The transcript has one speaker, **Speaker**, because Arctic's speech-to-text does not tell voices apart. Rename it on
the **Transcript** tab as you would on any meeting.

An imported meeting's recap email goes to its owner only, and only if you switched recaps on. It never goes to the
people you named.

## Find imported meetings

- While it runs, a meeting's row carries an **Importing** chip. If it did not finish, the chip reads **Import failed**,
  and pointing at it shows why.
- A finished import carries a chip: **Uploaded** or **Recorded**.

The meeting's header reads "Imported" and where it came from, such as "Imported · Uploaded file". A meeting you
imported has no notetaker controls and no playback. One brought in from Google Drive or a link by an earlier version
keeps **Open original** under its title.

## Limits

- 5 GB for one file.
- 18 MB for a file an AI assistant hands over in one step. A bigger file goes up in parts.
- 5 hours for one recording.
- 200 recordings in one import.
- 50 people named in one import.

## Troubleshooting

### This file has no audio track, so there is nothing to transcribe

Cause: the file holds video with no sound. Upload a version that has audio.

### This recording is longer than 5 hours

Cause: one import takes at most 5 hours. Cut the recording into shorter parts and import each.

### This file is larger than 5 GB

Cause: one import takes at most 5 GB. Cut the file or save it at a smaller size, then import it again.

### There is not enough free disk space on the server for this file

Cause: the server cannot hold the file while it works. Ask whoever runs the server to free space, then select
**Retry**.

### The upload was interrupted

Cause: your connection dropped, or you closed the page before the file finished going up. Arctic can resume a file when
the page stays open. If the row still reads **Failed**, select **Retry**, or upload the file again when it says so.

### Importing recordings is turned off on the playground

Cause: the playground cannot limit how large a file or how much audio one person sends. Use your own server.

### Importing recordings is turned off on this server

Cause: whoever runs the server turned imports off for everyone. Ask them, or see
[Running Arctic](/self-host/running-arctic#recording-imports) if you run it.

### No speech was found in this recording

Cause: the transcription found no words. Check that the file has speech and is not silent, then import it again.
