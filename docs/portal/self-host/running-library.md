---
title: Running Vulpes
type: concept
order: 170
who: Operator
mode: both
---

# Running Vulpes

This page covers what is specific to running Vulpes on your server: its file store, which holds the other apps'
files too, its PDF renderer, and how its backup proves itself.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/library` |
| Address | `library.<your-domain>`, with live editing at `/collab` on the same address |
| On the server | `127.0.0.1:3480` (the app) and `127.0.0.1:3481` (live editing) |
| Services | `app` (with live editing and the extractor, which reads the text out of files, inside it), `renderer` (makes PDFs), `db`, `migrate`; `extractor` runs the extractor in its own container when `WORKER_IN_APP=0` and `COMPOSE_PROFILES` has `extractor` |
| Settings | [Vulpes settings](/reference/settings/library) |

In `foxden` commands Vulpes is `library`: `--product library` names it in every command.

## The file store

Vulpes keeps every file in its file store. On a server with other apps, it is their file store too: once Fennec,
Corsac, Pampas, Culpeo, Swift, Sechura and Admin are linked to Vulpes, the files they store go to Vulpes. See
[The file store](/how-it-works/file-store).

- By default the store is a folder on the server (the `library-files` volume). Its size on
  [Server sizes](/reference/sizing) leaves the files out: plan the disk for what your team keeps. One file can be up
  to 500 MB (`LIBRARY_MAX_FILE_MB`), and each space has an upload quota of 10 GB unless it sets its own
  (`LIBRARY_SPACE_QUOTA_MB`, `0` for none).
- To keep the files in a bucket instead, on any S3-compatible service, set `LIBRARY_S3_ENDPOINT`, `LIBRARY_S3_BUCKET`,
  `LIBRARY_S3_ACCESS_KEY_ID` and `LIBRARY_S3_SECRET_ACCESS_KEY` (and `LIBRARY_S3_REGION` when it is not
  `us-east-1`), then restart Vulpes. The folder then only holds uploads on their way in.

A file's bytes stay in the store for 35 days after nothing refers to them any more (`LIBRARY_BLOB_RETENTION_DAYS`).
Keep that longer than backups are kept (`BACKUP_KEEP_DAYS`, 14), so every kept backup's files are still there.

## Its backup

The nightly backup at 01:55 is a database dump and a copy of the file store, made so that nothing is copied twice.
It checks that every file the dump refers to is in the copy, and reads each new one to check its contents; if one is
missing or wrong, the backup fails, is not kept, and the alert runs. What it found is kept in `backups/last-proof`.

- The dump goes off the server with the off-site copy, like every app's.
- The file copy is kept in `/opt/library/backups/files`, on the same server. To copy it off the server too, set up
  the off-site copy first, then set `LIBRARY_FILES_REMOTE` to an `rclone` crypt remote that you set up and keep the
  key of. Until both are set, the files of Vulpes and of every linked app are only on the server. The backup's proof
  reads the copy on the server, not the off-site one; [Back up and restore](/self-host/backup) gives the command that
  compares the two.
- With the store in a bucket, set `BACKUP_FILES_SOURCE` to `rclone`'s name for that bucket, so the backup can read it.

Restore the database and the files together with `foxden backup restore`. See
[Back up and restore](/self-host/backup).

- The restore refuses unless every file the dump refers to is in `/opt/library/backups/files`, and it reads the list
  of files out of the dump itself, so it needs no `.manifest` file. When `LIBRARY_FILES_REMOTE` is set in
  `/opt/library/.env`, it first fetches the files the local copy lacks from `<LIBRARY_FILES_REMOTE>/blobs` with
  `rclone copy --ignore-existing`, so on a new server you need no hand copy. It stops with a message when
  `LIBRARY_FILES_REMOTE` is set and `rclone` is not installed, or when the fetch fails, before it changes anything.
  Set up `rclone` with the same crypt remote first. `--from-remote` fetches only the dump.
- With `LIBRARY_FILES_REMOTE` blank, copy the files back yourself first:
  `rclone copy <your crypt remote>/blobs /opt/library/backups/files/blobs`.
- With the store in a bucket, `foxden backup restore` refuses to restore Vulpes, and asks you to copy
  `/opt/library/backups/files/blobs` into the bucket's `blobs/` folder first.

## Import pages

Vulpes imports pages from Notion, Confluence, a git repository and its own export archive. Each import is a script
that ships in the Vulpes image, and you run it on the server where Vulpes runs. It writes to the same database and
file store as the app, so it needs the app's settings, which the `app` service already has.

1. Put what you import on the server, in a folder the Vulpes user can read, such as `/opt/library/import`.
2. In `/opt/library`, run a dry run first. This example is for Notion; the other imports are in the table below:

   ```bash
   docker compose -f docker-compose.deploy.yml run --rm -v /opt/library/import:/import:ro app \
     node --import tsx scripts/import-notion.ts --as you@example.com --from /import/export.zip --space Handbook --dry-run
   ```

   The dry run reads the source and the database, writes nothing, and prints a report as JSON: how many pages it
   would make (`made`), add versions to (`added`), find already imported (`upToDate`), and leave out or skip
   (`leftOut`, `skipped`, each with a path and the reason).
3. Run the same command without `--dry-run`. It prints the same report with what it did. Running it again later
   adds only what is new, so you can import a fresh export over an earlier one.

| Script | Imports | Flags |
|---|---|---|
| `import-notion.ts` | A Notion export (**Markdown & CSV**, with subpages and files), as a zip or its folder | `--as`, `--from`, `--space`, `--type`, `--visibility`, `--skip`, `--dry-run` |
| `import-confluence.ts` | One Confluence space's HTML or XML export, as a zip or its folder | `--as`, `--from`, `--space`, `--type`, `--visibility`, `--skip`, `--dry-run` |
| `import-git.ts` | A folder of Markdown in a git repository, with its history | `--as`, `--repo`, `--map`, `--ref`, `--dry-run` |
| `import-archive.ts` | An archive that Vulpes exported (`.tar.gz`) | `--as` and the file's path, with no flag |

The flags:

- `--as` is the email address of the person the import acts as. It is required, and that person has to be active in
  Vulpes and **can manage** it. Anyone else gets `Only a manager imports.` (`Only a manager imports an archive.` for the archive), and nothing is written.
- `--from` is the Notion or Confluence export, and `--space` is the Vulpes space it goes into, by its slug or its
  name. The space is made when none matches. `--type` is the space type for a new space, and `--visibility` is
  `org`, `admins` or `private`; both default to what the space type says.
- `--skip` is a comma-separated list of patterns for files to leave out, or `none` to leave nothing out. Without it,
  the import uses its default list.
- `--repo` is the git repository's folder, `--ref` is its branch (the default is the repository's head), and `--map`
  is a JSON file that says which space each folder goes to. Keep the map file with your own configuration, and mount
  it into the container like the repository.
- `--dry-run` writes nothing.

An import never calls Notion or Confluence, and tells nobody: it sends no notice and no email. A file it cannot
import is not an error for the whole run. It appears in the report's `skipped` list with its path and the reason, and
the rest still imports. The script exits with a non-zero code, and prints a message on its own, when the person
behind `--as` is unknown or cannot manage Vulpes, when a required flag is missing, or when the source holds no pages.

## PDFs

Vulpes makes PDFs with its own renderer, a headless Chromium. It runs locked down: read-only, as a user that is not
root, with no capabilities, its own `seccomp` profile, and on an internal network with no way off the server; inside
it, every request a page makes is blocked. Its limits are settings: `LIBRARY_RENDERER_MEMORY`, `LIBRARY_RENDERER_CPUS`,
`LIBRARY_RENDERER_PIDS` and `LIBRARY_RENDERER_TMP_MB`. A new install has PDFs on (`LIBRARY_RENDERER_URL`); leave it
blank to turn them off.

## Link cards in Slack

A link to a page that everyone in the company can read unfurls into a card in Slack. It is off until both
`SLACK_BOT_TOKEN` (holding `links:read` and `links:write`) and `SLACK_SIGNING_SECRET` are set. Point the Slack app's
event requests at `/api/slack/events` on Vulpes' address, and subscribe it to the `link_shared` event. Vulpes checks
Slack's signature on each request. A page in the trash, marked confidential, deleted or archived, or one only some of
the company can read, gets no card. Other link previews (WhatsApp, LinkedIn, iMessage and the like) show the plain
Vulpes card for an address behind sign-in, with nothing about the page in it. Each card sent is recorded in the activity
log by page.

## Email

Vulpes sends email only when it has both a sender and a key, which `foxden email set` and **Server** ›
**Connections** give it together. It refuses to start with one and not the other. It can also send through your own
mail server with `SMTP_URL`. See [Set up outgoing email](/self-host/email).

## Secrets and sign-in

Vulpes' `APP_SECRET` signs sessions and live-editing tokens. A new one signs everybody out; keep it with the server.

With Admin on the server, people sign in to Vulpes through Admin. On its own, the hand-over screen prints a setup
link (`/setup?token=...`) that creates Vulpes' first account; `foxden console link --product library` prints it
again. Once someone can manage Vulpes, the link opens nothing.
