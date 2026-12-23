---
title: Vulpes as the file store
type: concept
order: 70
who: Operator
mode: both
---

# Vulpes as the file store

This page explains how Vulpes keeps the files of other Foxden apps, which apps use it, and what that means for your
storage and your backups.

Vulpes is an app people use for pages and files. It is also the suite's file store: once your server links an app
to Vulpes, every file that app keeps is stored in Vulpes, in one place that is deduplicated and backed up with
Vulpes. People never see these files in Vulpes' spaces; each app still shows its own files on its own screens.

## Which apps keep their files in Vulpes

| App | What it keeps there |
|---|---|
| Fennec | Client documents and each of their versions, uploaded proposals, partner agreements. |
| Corsac | Original documents, sealed documents, certificates, signature images, logos. |
| Pampas | Respondents' uploads, exports, share images, fonts. |
| Culpeo | Images pasted into conversations. |
| Swift | Pictures and other files of its own, and lists waiting to be imported. |
| Sechura | Files on records, the documents it makes, and exports. |
| Foxden Admin | Files an AI assistant uploads through the gateway, kept for seven days. |

Arctic and Cape keep their own files, including meeting and call recordings, in their own volumes. Vulpes' own
pages and files are in the same store.

Arctic's recording imports keep no file at all. An imported recording is converted and transcribed in a scratch
folder on the Arctic server, then deleted, and nothing goes to Vulpes. Only the meeting it becomes stays, in Arctic's
database.

## How an app decides where to write

Every app gets its file store from one shared function, `productObjectStore`, which decides on every call:

- **Linked to Vulpes**: the app has the secret for its link to Vulpes (named `files:<app>`) and knows Vulpes'
  address. Every new file goes to Vulpes. Files the app wrote before it was linked are still read from its own
  folder.
- **Not linked**: the app writes to its own folder, as an app running alone does.

The secret is derived from the server's box key when both apps are installed together with `foxden`, or set by hand:
`LIBRARY_FILES_SECRET` and `LIBRARY_ORIGIN` in the app, and the same secret in Vulpes as `FILES_SECRET_FENNEC`,
`FILES_SECRET_CORSAC`, `FILES_SECRET_PAMPAS`, `FILES_SECRET_COMMUNICATIONS` (Culpeo), `FILES_SECRET_PULSE` or `FILES_SECRET_MANAGEMENT`
(Admin). Without `LIBRARY_ORIGIN`, an app finds Vulpes at its usual address under `CODEFOX_APEX`.
`foxden link set` writes both ends; **Server** › **Products** in Admin offers the same. Because the decision is made
on every call, an app needs no restart beyond the one that loads its new settings.
Swift's secret in Vulpes is `FILES_SECRET_GROWTH`, and Sechura's is `FILES_SECRET_SECHURA`.

## What Vulpes does with a file

The request and its checks are traced in [Key flows, end to end](/how-it-works/flows). In short:

- **Each app reaches only its own files.** The app signs each request with its own link secret, and Vulpes files
  the bytes under that app's name. Another app's secret cannot read or write them.
- **A file is written once.** Writing to a name that exists is refused, so a file is never replaced. A new version is
  a new file.
- **The bytes are checked.** The app signs the SHA-256 of the bytes, and Vulpes refuses bytes that hash to anything
  else.
- **Identical bytes are stored once**, whichever app or page they belong to.
- **Deleting is delayed.** Deleting removes the name at once; the bytes are removed by Vulpes' sweeper after the
  retention period (35 days unless you set `LIBRARY_BLOB_RETENTION_DAYS`), so restoring a database snapshot that
  still names a file finds it.
- **The size limit is Vulpes'** (`LIBRARY_MAX_FILE_MB`, 500 MB unless you change it).

## Where the bytes are on disk

Vulpes keeps every file in its store: a Docker volume by default, or an S3-compatible bucket when you set all four
of Vulpes' S3 keys. Plan Vulpes' disk for every linked app's files, not only Vulpes' own. See
[Running Vulpes](/self-host/running-library) and [Server sizes](/reference/sizing).

## Backups

Vulpes' nightly backup holds its database (encrypted with the backup passphrase), a list of every file the
database names (other apps' files included), and a copy of those files. It fails if a named file is missing, rather
than writing a backup that cannot be restored.

The copy of the files is kept as plain files in Vulpes' `backups` folder, not encrypted with the passphrase. The
off-site copy that `foxden backup offsite set` and Admin's **Backups** page set up sends Vulpes' database backup,
not the files. To keep the files off the server too, set up an encrypted rclone remote (rclone's `crypt` type) and
name it on the server:

```bash
foxden config set LIBRARY_FILES_REMOTE <remote>: --product library
```

Until both off-site copies are set, Vulpes' backup log says each backup is local only.

Once an app is linked, its new files are in Vulpes' backup, not in the app's own. Restore Vulpes with the apps
that keep files in it, and keep Vulpes' retention period longer than the number of days your backups are kept
(14 unless you change it). See [Back up and restore](/self-host/backup).

## Related

- [The parts of Foxden](/how-it-works/big-picture)
- [Where your data lives](/how-it-works/data)
- [Vulpes, documents and pages](/apps/library/)
