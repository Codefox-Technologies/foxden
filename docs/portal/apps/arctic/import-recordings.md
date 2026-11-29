---
title: Import recordings
type: task
order: 25
who: Can use
mode: both
needs: AI in Foxden Admin, for written notes
keywords: upload, voice memo, YouTube, Google Drive, folder, playlist, transcribe existing video, audio file, past meeting, Vimeo, Loom, Dropbox, import
---

# Import recordings

This page lets you turn recordings you already have, such as audio files, videos, voice memos and links, into past
meetings in Arctic, each with a transcript, notes and a summary.

## Before you start

- You can sign in to Arctic. The notetaker is not involved: an imported recording needs no call.
- For Google Drive, your server has Google set up and you can sign in to the Google account that holds the files. See
  [Set up Arctic for your team](/apps/arctic/set-up-for-your-team#let-people-import-from-google-drive).
- For notes and a summary, AI is on in Foxden Admin. Without it, Arctic still writes the transcript, and writes the
  notes on the server without a model (see [Read a meeting](/apps/arctic/read-a-meeting#troubleshooting)).
- Your server allows imports: the playground turns them off, and an operator can turn them off on any server.

## Open the import dialog

Select **Import** in the rail, or open the command palette and choose **Import recordings**. The **Import recordings**
dialog opens over the page you were on, with four tabs under **Import from**: **Upload**, **Google Drive**, **Link**
and **Record**. When you have imported something in the last 7 days, **Recent imports** sits above the tabs.

The button at the foot counts what you picked: **Import 3 recordings**. You pick files, links or recorded audio on the
tabs, then choose the options under them, then select that button.

## Upload files

1. Open the **Upload** tab.
2. Drop audio or video files on **Drop audio or video files here**, or select **Choose files**. You can add several.
3. Check the list under **Files to upload**. Remove a file you added by mistake.
4. Select the import button, such as **Import 3 recordings**.

Arctic takes common audio and video types, such as MP3, M4A, WAV, OGG, FLAC, WebM, MP4, MOV and MKV. The file's own
date becomes the meeting's date, and its name, without the extension, becomes the title.

## Import from Google Drive

You connect Google Drive once, then paste links to files or folders.

1. Open the **Google Drive** tab.
2. Select **Connect Google Drive**. Google's own consent screen opens. Arctic asks only to read, and it reads only the
   files you import.
3. Approve it. You come back to the dialog on the **Google Drive** tab, which now reads "Reading Drive as" and your
   Google address.
4. Paste links to Drive files or folders into **Paste links to Drive files or folders, one per line**.
5. Select **Find recordings**. Arctic lists the audio and video files behind the links. A folder includes the files in
   its sub-folders.
6. Tick the recordings to import. Every new one starts ticked; **Select all** and **Select none** change the whole
   list, and the line above it says how many are selected, such as "4 of 6 selected".
7. Select the import button, such as **Import 3 recordings**.

A recording you imported before shows an **Imported** chip and an **Open** button, and cannot be ticked. If you
decline Google's screen, the dialog says "Google Drive access was not granted, so nothing was connected." Select
**Disconnect** beside your address to stop Arctic reading your Drive. You connect your own Google account: nobody else's
Drive is reached through yours.

## Import from a link

1. Open the **Link** tab.
2. Paste links into the box, one per line. Arctic accepts:
   - YouTube videos and playlists,
   - Vimeo and Loom videos,
   - Dropbox share links to a file,
   - Drive file and folder links (connect Google Drive first),
   - direct `https` links to an audio or video file.
3. Select **Find recordings**, tick the ones you want, and select the import button, such as **Import 3 recordings**.

A playlist becomes one meeting for each video in it. A link has to be `https`, and has to lead to the file itself: a
page that only plays it does not work. A link that needs a sign-in cannot be read.

If the tab shows a line saying your server can import direct links only, YouTube, Vimeo and Loom links do not work
there. Ask whoever runs the server.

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
plain words, such as "Import yesterday's client call from my Downloads folder into Arctic" or "Import this YouTube
playlist into Arctic".

- **A file on your computer.** An assistant that can run commands on your computer, such as Claude Code, uploads it in
  parts, up to 5 GB. It asks Arctic for an upload address, then sends the file there. If the upload stops, asking
  again carries on from where it stopped.
- **A link or a Google Drive folder.** The assistant hands over the link, as the **Link** tab does.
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
| **Downloading** | The server is fetching a Drive file or a link. |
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
- A finished import carries a chip with its source: **Drive**, **YouTube**, **Vimeo**, **Loom**, **Link**, **Uploaded**
  or **Recorded**.
- In **Schedule**, the **Source** filter narrows the list. It appears once you have imported something, and offers
  **Notetaker**, **Imported**, **Uploaded**, **Recorded in Arctic**, **Google Drive** and **Link**.

The meeting's header reads "Imported" and the source, such as "Imported · YouTube". A meeting you imported has no
notetaker controls. For Drive and link imports, **Open original** under the title leads to the source; an uploaded
file has no link and no playback.

## Limits

- 5 GB for one file.
- 18 MB for a file an AI assistant hands over in one step. A bigger file goes up in parts.
- 5 hours for one recording.
- 200 recordings in one import. A folder or playlist with more lists only the first 200.
- 50 links in one lookup.
- 50 people named in one import.

## Troubleshooting

### YouTube asked this server to sign in

Cause: YouTube refuses the server's request for the video, which it does for some videos and some servers. Upload the
file instead. Ask whoever runs the server if every YouTube link fails.

### This video is private, or is unavailable or was removed

Cause: the video's owner made it private or took it down. Ask for the file and upload it, or use a link that anyone can
open.

### That link opens a web page, not an audio or video file

Cause: the link leads to a page that plays the file, not to the file. Paste the direct link to the file, or a YouTube,
Vimeo or Loom link. If you only have a page, download the file and upload it.

### This file has no audio track, so there is nothing to transcribe

Cause: the file holds video with no sound. Upload a version that has audio.

### This recording is longer than 5 hours

Cause: one import takes at most 5 hours. Cut the recording into shorter parts and import each.

### This file is larger than 5 GB

Cause: one import takes at most 5 GB. Cut the file or save it at a smaller size, then import it again.

### Google Drive access has expired or was removed

Cause: Google no longer honours the connection, for example because you removed Arctic's access in your Google account.
Open the **Google Drive** tab, select **Connect Google Drive** and approve it again, then select **Retry** on the
failed import.

### There is not enough free disk space on the server for this file

Cause: the server cannot hold the file while it works. Ask whoever runs the server to free space, then select
**Retry**.

### The upload was interrupted

Cause: your connection dropped, or you closed the page before the file finished going up. Arctic can resume a file when
the page stays open. If the row still reads **Failed**, select **Retry**, or upload the file again when it says so.

### Google is not set up on this server

Cause: the **Google Drive** tab shows this when the server has no Google client. Ask whoever runs the server to set
up Google (see [Change server settings](/self-host/configure)). Uploads, links and recordings work without it.

### This server cannot import video links

Cause: the server has no video downloader, so YouTube, Vimeo and Loom links fail. Direct links to a file still work.
Ask whoever runs the server, or upload the file.

### Importing recordings is turned off on the playground

Cause: the playground cannot limit how large a file or how much audio one person sends. Use your own server.

### Importing recordings is turned off on this server

Cause: whoever runs the server turned imports off for everyone. Ask them, or see
[Running Arctic](/self-host/running-arctic#recording-imports) if you run it.

### No speech was found in this recording

Cause: the transcription found no words. Check that the file has speech and is not silent, then import it again.
