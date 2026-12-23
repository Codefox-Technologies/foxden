---
title: Back up and restore
keywords: backup
type: task
order: 60
who: Operator
mode: both
---

# Back up and restore

This page lets you check and run the server's backups, copy them off the server, keep what backups leave out, and
put a backup back, on the same server or a new one.

## How backups work

The installer sets up backups for every app; you do not need to turn them on.

- **Every night** each app backs itself up at its own time, in the server's time zone: Fennec 01:15, Corsac 01:25,
  Admin 01:30, Arctic 01:35, Pampas 01:40, Cape 01:45, Culpeo 01:50, Vulpes 01:55, Swift 02:00, Sechura 02:05.
- **Encrypted**: each backup is encrypted on the server with that app's passphrase file, which the installer makes in
  `/etc/foxden` (for Fennec, `/etc/foxden/fennec-backup.pass`) and lists on the hand-over screen. The backup refuses
  to run without it. That file is the only key to the app's backups.
- **Kept 14 days** in the app's `backups` folder (for Fennec, `/opt/codefox-crm/backups`). The `BACKUP_KEEP_DAYS`
  setting changes it.
- **Tested every week**: every Sunday after 03:00, at the same minute past the hour as its nightly backup (Fennec at
  03:15), each app checks that its newest backup opens and is whole. To run the same check by hand, run
  `foxden backup --verify --product <app>`, for example `foxden backup --verify --product fennec`. It logs to
  `/var/log/<stack>-restore-verify.log`.
- **Logged** to `/var/log/<stack>-backup.log`, for example `/var/log/codefox-crm-backup.log`.

Until you set up an off-site copy, the backups are on the same server as the data, and losing the server loses both.

## What a backup holds

| App | In its nightly backup |
|---|---|
| Foxden Admin | Its database. |
| Fennec | Its database, and the uploaded files (proposals, partner agreements and documents). |
| Arctic | Its database: meetings, transcripts and calendar connections. |
| Corsac | Its database, and its data folder: every uploaded original, sealed document, signature image and certificate. |
| Pampas | Its database, and the files people upload with their answers. |
| Culpeo | Its database, and the attachments in conversations. |
| Cape | Its database. Call recordings are not in it (see below). |
| Vulpes | Its database, and a copy of every file the database refers to. The backup fails if one is missing. |
| Swift | Its database, and its data volume: uploaded pictures, and lists waiting to be imported. |
| Sechura | Its database, and its files: what people attach to records, the documents it makes, and exports. |

On a server with Vulpes, Vulpes is the file store for the other apps too: once Fennec, Corsac, Pampas, Culpeo, Swift,
Sechura and Admin are linked to it, the files they store from then on are kept in Vulpes, and Vulpes' backup holds them. Their
own backups still hold the files from before. Restore Vulpes together with them. See
[Running Vulpes](/self-host/running-library).

## What a backup does not hold

The off-site copy you set in Admin, or with `foxden backup offsite set`, carries every app's database and the files
archives of Fennec, Corsac, Pampas, Culpeo, Swift and Sechura. It does not carry Vulpes' uploaded files, which on a server with Vulpes
are every app's files, or Cape's call recordings. Those stay on the server until you set up their own copy (see
[Cape's recordings and Vulpes' files](#cape-s-recordings-and-vulpes-files)). Without it, losing the server loses them:
Vulpes cannot be restored on a new server at all, and Cape's calls come back without their audio.

None of these are in any backup. Keep each one some other way.

| Not backed up | Why it matters | How to keep it |
|---|---|---|
| Each app's `.env` file | It holds the secrets the installer made. Some must be the same on a new server, or data cannot be opened. | Copy each app's `.env` (in its folder under `/opt`, for Fennec `/opt/codefox-crm/.env`) to your password manager or another safe place off the server, and again after you change a secret. |
| The files in `/etc/foxden` | The backup passphrase files, the box key, and the shared settings in `suite.env`. Without the passphrase file, the backups cannot be opened. | Copy the folder off the server, as above. Never keep the passphrase files in the same place as the off-site backups. |
| Root's `rclone` settings, `/root/.config/rclone/rclone.conf` | The key to your off-site bucket, and the keys of the crypt remotes for Cape's recordings and Vulpes' files. A new server needs them to read the copies. | Keep the bucket's key and each crypt remote's keys in your password manager. |
| The certificates | None needed: Let's Encrypt issues new ones on a new server. | Nothing to do. |
| Cape's call recordings | Calls lose their audio. | Copy them to a storage bucket of their own (below). |
| Vulpes' file copy, off the server | The off-site copy holds Vulpes' database, not its files, which on a server with Vulpes include the other apps' files. | Copy the files to a bucket of their own (below). |
| Arctic's notetaker sign-ins and video recordings | The notetaker accounts must be connected again. Video is kept only when video recording is on. | Connect the accounts again after a restore; see [Running Arctic](/self-host/running-arctic). |
| Files assistants hand through Admin's assistant gateway | They expire after seven days anyway. On a server with Vulpes, Vulpes holds them. | Nothing to do. |
| The updater's database snapshots | They exist only to roll back an update. | Nothing to do. |

The hand-over screen at the end of the install lists the secrets and passphrase files to keep, and
`foxden doctor` reminds you of the secrets on every run.

## Copy backups off the server

**In Admin:**

1. Create a bucket with your storage provider (Amazon S3, an S3-compatible service such as Cloudflare R2 or Hetzner,
   or Backblaze B2), and a key that may write to it.
2. Open **Server** › **Backups** and select **Set up** on the **Off-site copy** card.
3. Choose the **Storage**, type the **Bucket**, and optionally a **Folder**. For S3-compatible storage that is not
   Amazon's, type its **Endpoint**.
4. Paste the **Key ID** and **Key secret**, then select **Save destination**.

**With the CLI:**

```bash
foxden backup offsite set --provider s3 --bucket company-backups --endpoint https://fsn1.your-objectstorage.com
```

`foxden` asks for the key pair, checks that it can list the bucket, and points every app at it. Use `--provider b2`
for Backblaze B2. `--prefix` is the folder inside the bucket. `foxden backup offsite check` tests the destination
again; `foxden backup offsite clear` stops the copy; `foxden backup offsite sync` points an app that has no
destination (one added later, for example) at the one already set. `--region` gives a region, `--dry-run` runs the
check and changes nothing, and `--no-check` saves the destination without listing the bucket. A destination you set
by hand in an app's `.env` is kept unless you add `--force`. The folder is a path of up to 8 names made of letters,
digits, dots, hyphens and underscores.

In Admin, once a destination is saved the card offers **Change** and **Stop the copy**; stopping leaves what is already
in the bucket as it is. The **Region** field is optional.

In a script, pipe the key pair in as one JSON object with `--keys-stdin` and add `--yes`; for B2 the key ID is the
`keyID` and the secret is the `applicationKey`:

```bash
printf '%s' '{"accessKeyId": "<key id>", "secretAccessKey": "<key secret>"}' \
  | foxden backup offsite set --provider s3 --bucket company-backups --prefix suite \
      --endpoint https://fsn1.your-objectstorage.com --keys-stdin --yes
```

Each app's copies go to `<bucket>/<folder>/<id>`, where the id is `management` for Admin, `fennec`, `recall` for
Arctic, `corsac`, `pampas`, `communications` for Culpeo, `cape`, `library`, `growth` for Swift and `sechura`. On the server the bucket is the
`rclone` remote `foxden-offsite`. With the folder `suite`, Fennec's copies are at
`foxden-offsite:company-backups/suite/fennec`; with no folder, at `foxden-offsite:company-backups/fennec`. `foxden`
adds no folder of its own, so give each server that shares a bucket a folder of its own. Only encrypted backups
leave the server. The backups already on the server are not copied; the next one is the first. **Server** ›
**Backups** shows, for each app, whether its newest backup arrived.

This copy holds the databases and the files archives of Fennec, Corsac, Pampas, Culpeo, Swift and Sechura. Vulpes'
files and Cape's recordings stay on the server until you set up their own copy, below.

### Cape's recordings and Vulpes' files

These are copied as plain files, not encrypted archives, so each needs an `rclone` crypt remote that you set up with
`rclone config` on the server, and whose key you keep.

A crypt remote encrypts what it stores inside another remote. Point each one at a folder of its own that is not one
of the apps' folders above: for example `foxden-offsite:company-backups/cape-recordings` for Cape and
`foxden-offsite:company-backups/library-files` for Vulpes, or a bucket of their own (then make an `rclone` remote for
that bucket first). Create the bucket before you make the crypt remote: neither `foxden` nor the backups create one.

**Cape**:

1. Give Cape a folder for its recordings. The recordings copy reads them from the server, so `CAPE_DATA_DIR` must
   name a folder: until it does, the copy stops with `CAPE_DATA_DIR is unset`. With a disk of its own, mount it and
   use its mount point. Without one, use a folder on the main disk, such as `/srv/cape-data`, and first copy in what
   Cape already holds in its `cape_cape-data` Docker volume (`docker volume inspect cape_cape-data` shows where it
   is). Either way the folder needs a file named `.cape-volume` and must belong to Cape's user, or Cape's call engine
   refuses to start:

   ```bash
   mkdir -p /srv/cape-data
   cp -a /var/lib/docker/volumes/cape_cape-data/_data/. /srv/cape-data/
   touch /srv/cape-data/.cape-volume
   chown -R 10420:10420 /srv/cape-data
   ```

2. Set the folder: `foxden config set CAPE_DATA_DIR /srv/cape-data --product cape`.
3. Restart Cape so it uses the folder, when no calls are running: `foxden restart --product cape`.
4. Set the crypt remote:
   `printf '%s' 'cape-recordings:' | foxden config set CAPE_RECORDINGS_REMOTE --stdin --product cape`.
5. Add the copy and its check to root's crontab (`crontab -e` as root). Nothing adds them for you:

   ```
   */15 * * * * COMPOSE_DIR=/opt/cape /opt/cape/deploy/backup.sh --recordings >> /var/log/cape-recordings.log 2>&1
   30 2 * * * COMPOSE_DIR=/opt/cape /opt/cape/deploy/backup.sh --verify-recordings >> /var/log/cape-recordings.log 2>&1
   ```

   The first copies new recordings every 15 minutes, and never deletes one on the remote. The second checks once a
   night that every recording on the server has the same bytes on the remote. Until the first line is there,
   `foxden backup --product cape` says Cape's recordings are not backed up.

**Vulpes**: set `LIBRARY_FILES_REMOTE` to the crypt remote, for example
`printf '%s' 'library-files:' | foxden config set LIBRARY_FILES_REMOTE --stdin --product library`. Once the off-site
copy is set, the nightly backup then copies the files to `<LIBRARY_FILES_REMOTE>/blobs` too. With
`LIBRARY_FILES_REMOTE` alone, the files stay on the server. Until both are set, `foxden backup` says Vulpes' uploaded
files are not copied off this server.

Nothing checks Vulpes' off-site files on a schedule: the nightly backup checks the copy on the server,
`/opt/library/backups/files`. To check that the off-site copy has the same bytes, run, with your remote in place of
`library-files:`:

```bash
rclone cryptcheck /opt/library/backups/files/blobs library-files:/blobs --one-way
```

Admin can set Cape's **Recordings folder** under **Server** › **Products** › **Cape**. It shows **Off-server copy of
recordings** but never sets it, and never sets `LIBRARY_FILES_REMOTE`: any setting that names a remote is set with the
CLI on the server.

## Back up now and check a backup

- **In Admin:** on **Server** › **Backups**, select **Back up now** for every app, or open the ⋯ menu on one app's
  row and select **Back up**.
- **With the CLI:** `foxden backup --now --product fennec` runs the backup and shows its output.
  `foxden backup --verify --product fennec` proves the newest backup restores. `foxden backup --schedule` shows when
  each app is backed up.

To be told when a backup fails, set `BACKUP_ALERT_CMD` to a command the server runs on failure, and
`BACKUP_HEARTBEAT_CMD` to one it runs on success (for example a ping to an uptime monitor). Set them with the CLI;
Admin never sets a setting whose value runs as a command.

## Restore a backup on the same server

Restoring replaces the app's data, so it is done on the server with the CLI, never from Admin.

1. Find the backup. Each app's backups are in its `backups` folder, named by the time they were taken, for example
   `codefox_crm-20261118-011500.dump.gpg` for Fennec's database. Its files, when the app has them, sit beside it with
   the same time. Vulpes' files are in one copy shared by all its backups, `/opt/library/backups/files`; restore
   names only the `library-<stamp>.dump.gpg` file.
2. Run `foxden backup restore /opt/codefox-crm/backups/codefox_crm-20261118-011500.dump.gpg --product fennec`. To
   restore from the off-site copy, add `--from-remote` with the remote path instead of a local file, for example
   `--from-remote foxden-offsite:company-backups/suite/fennec/codefox_crm-20261118-011500.dump.gpg`. `--dry-run` shows
   what would happen and touches nothing.
3. Read the summary and confirm.

`foxden` checks that the backup opens and is whole before it touches anything, keeps a copy of the live data from
before the restore, restores the database and files, makes new values for the secrets that only pair the app with
its server, and lists anything you must change elsewhere (for example a redirect address at Google). It then runs
`foxden doctor` and fails if a check is red.

### Restore from the off-site copy

`--from-remote` copies only the one file you name into the app's `backups` folder. Fennec fetches its files archive
by itself. For Corsac, Pampas and Culpeo, first copy the files archive of the same time into the app's `backups`
folder, or the restore refuses with `no ... archive beside ...`:

| App | Files archive | Its `backups` folder |
|---|---|---|
| Corsac | `corsac-data-<stamp>.tar.gpg` | `/opt/corsac/backups` |
| Pampas | `pampas-uploads-<stamp>.tar.gpg` | `/opt/pampas/backups` |
| Culpeo | `communications-attachments-<stamp>.tar.gpg` | `/opt/communications/backups` |
| Swift | `growth-uploads-<stamp>.tar.gpg` | `/opt/growth/backups` |
| Sechura | `sechura-data-<stamp>.tar.gpg` | `/opt/sechura/backups` |

For example, `rclone copy foxden-offsite:company-backups/suite/corsac/corsac-data-20261118-012500.tar.gpg /opt/corsac/backups`,
then `foxden backup restore --from-remote foxden-offsite:company-backups/suite/corsac/corsac-20261118-012500.dump.gpg --product corsac`.

Vulpes needs its files as well, not its manifest. When `LIBRARY_FILES_REMOTE` is set, its restore fetches the files
it lacks from that crypt remote by itself; see [Running Vulpes](/self-host/running-library).

## Recover onto a new server

First check what the off-site copy can bring back:

- **Every app's database**, and the files archives of Fennec, Corsac, Pampas and Culpeo, once the new server is
  connected to the same off-site copy (step 5).
- **Vulpes' files** only when `LIBRARY_FILES_REMOTE` was set on the old server together with the off-site copy, and
  you still have that crypt remote's key. Without them, Vulpes cannot be restored on a new server: its restore
  refuses while any file its database refers to is missing. The files that Fennec, Corsac, Pampas, Culpeo and Admin
  stored in Vulpes are then lost with the old server too.
- **Vulpes with its file store in a bucket** (`LIBRARY_S3_BUCKET`) cannot be restored with `foxden backup restore`
  at all: it refuses while that setting is there.
- **Cape's recordings** only when `CAPE_RECORDINGS_REMOTE` was set on the old server and you still have that crypt
  remote's key.

Then:

1. Get a new server and point your DNS at it. See [Plan your server](/self-host/plan).
2. Run `foxden init` with the same apps, the same domain and the same Owner email address. Run on the server without
   questions, it needs `FOXDEN_LOCAL=1`; see [Install Foxden](/self-host/install).
3. Put each old passphrase file back in `/etc/foxden`, replacing the new one of the same name. A new passphrase does
   not open old backups. Keep the new server's own `box.key` and `suite.env` there: the installer wired this
   server's apps to each other from them, and the old ones would not match. (Admin's control service needs no file:
   both ends work its key out from Admin's `APP_SECRET`, which step 4 puts back.)
4. As root, edit each of these apps' `.env` and put back the old `APP_SECRET` from your copy, then restart the app
   with `foxden restart --product <app>` (in a script, add `--yes`). `foxden config` refuses to set it, because the
   installer makes it.
   - **Admin**: it protects Admin's signing keys. With a new one, no app can trust Admin again.
   - **Fennec**: Google and Microsoft connections, assistant keys, unsubscribe links already sent, and partner portal
     invitations and intake links depend on it. A new one also signs everybody out.
   - **Corsac**: it protects the key that seals documents. Corsac reports unhealthy from this restart until its
     restore (step 9) is done, because the new database's sealing key was made with the new secret. That is
     expected.
   - **Pampas**: it protects webhook secrets, the Fennec pairing and captcha keys saved in Pampas, and signs the
     links below.
   - **Culpeo**: it protects the Slack and WhatsApp tokens saved in Culpeo, and signs the links below.
   - **Cape**: it protects stored documents and the phone account saved in Cape.
   - **Vulpes**: a new one signs everybody out.
   - **Swift**: every unsubscribe, preferences and tracked link already sent is signed under it.
   - **Sechura**: it encrypts the credentials saved in Sechura, and signs its links.
   - **Arctic** has `AUTH_SECRET` instead (or `CALENDAR_TOKEN_KEY`, when you set one): put it back too. It encrypts
     every transcript and calendar connection, and without it the restored transcripts cannot be read.
5. Connect this server to the same off-site copy: run `foxden backup offsite set` with the same `--provider`,
   `--bucket`, `--prefix` (the folder), `--endpoint` and, if you gave one, `--region` as the old server (the old
   `/etc/foxden/offsite.json` lists them), and give the same key pair when it asks, or pipe it with `--keys-stdin` as
   shown under [Copy backups off the server](#copy-backups-off-the-server). Until then, `--from-remote` cannot reach
   the copies: the connection lives in root's `rclone` settings, which no backup holds.
6. For Vulpes and Cape, bring their crypt remotes back, with the same names and keys as on the old server. If you kept
   the old `rclone.conf`, put its crypt sections, and any remote they wrap other than `foxden-offsite`, into
   `/root/.config/rclone/rclone.conf`; it holds their keys. Otherwise make them again with `rclone config`. Then set
   `LIBRARY_FILES_REMOTE`, and Cape's `CAPE_DATA_DIR` and `CAPE_RECORDINGS_REMOTE`, as they were, and add Cape's two
   schedule lines to root's crontab again. See [Cape's recordings and Vulpes'
   files](#cape-s-recordings-and-vulpes-files).
7. List each app's backups to find the newest: `rclone lsf foxden-offsite:<bucket>/<folder>/<id>`, with the ids
   above, for example `rclone lsf foxden-offsite:company-backups/suite/fennec`.
8. Put the rest of each backup beside it:
   - **Corsac, Pampas, Culpeo, Swift and Sechura**: the files archive of the same time, as under "Restore from the
     off-site copy" above.
   - **Vulpes**: nothing. With `LIBRARY_FILES_REMOTE` set, its restore fetches the files the dump refers to from
     `<LIBRARY_FILES_REMOTE>/blobs` before it changes anything. It needs no manifest.
   - **Cape**: nothing. Its restore copies back, from `CAPE_RECORDINGS_REMOTE`, only the files the restored database
     refers to (call recordings, prompt audio and uploads); a recording that was deleted on the old server does not
     come back.
9. Restore each app's newest backup with
   `foxden backup restore --from-remote foxden-offsite:<bucket>/<folder>/<id>/<file> --product <app>`. Restore
   Vulpes together with the apps that keep files in it.
10. Bring email and sign-in back. The email sender and the Google and Microsoft clients are kept in the server's
    settings files, not in Admin's database, so no backup holds them. Until you set them again, Admin's sign-in page
    says **Nobody can sign in here yet**. Your copy of the old Admin `.env` (`/opt/codefox-auth/.env`) holds the old
    values: `RESEND_FROM_EMAIL` and `RESEND_API_KEY`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and
    `ENTRA_CLIENT_ID` and `ENTRA_CLIENT_SECRET`. The old `/etc/foxden/suite.env` holds them too, with the sender as
    `EMAIL_FROM`. Copy those values, not the whole files: the rest holds the old server's own secrets, such as
    Admin's database password and the box key.
    1. Set the email sender: run `foxden email set`, or in a script
       `foxden email set --from hello@acme.com --resend-key-file resend.key --yes`. See
       [Set up outgoing email](/self-host/email).
    2. Sign in to Admin as the Owner. Once email is set, use the email link on the sign-in page. Before that, open the
       setup link that `foxden console link` prints: it signs in the Owner email given to `foxden init` while no way to
       sign in is set up.
    3. Open **Server** › **Connections** and set the **Google** and **Microsoft** clients again. See
       [Change server settings](/self-host/configure).
11. Do the steps each restore lists, and run `foxden checkup --product <app>` for each app.

With the old `APP_SECRET` back, as in step 4, the links Pampas and Culpeo already sent keep working; a public form's
link never depends on it. Without the old one:

- **Pampas**: the personal links sent to named recipients, their reminder stop links, the links respondents got to
  see or change their answer, and links to resume a saved draft stop working; send them again. Each webhook's secret
  must be rotated, and a Fennec pairing or captcha keys saved in Pampas' settings entered again; see
  [Running Pampas](/self-host/running-pampas).
- **Culpeo**: the emailed links that reopen a conversation or stop its email updates stop working, and staff sign in
  again. Its Slack token, and its WhatsApp token when WhatsApp is on, must be pasted again in its settings; see
  [Running Culpeo](/self-host/running-culpeo).

## Troubleshooting

### BACKUP_PASSPHRASE_FILE does not exist

`foxden backup restore: BACKUP_PASSPHRASE_FILE (...) does not exist.` Put the passphrase file the backup was made
with in place first. A new passphrase will not open the old backup.

### The backup is local only

The backup log says `BACKUP_RCLONE_REMOTE is unset` and `this backup is LOCAL ONLY and does not survive box loss`.
Set up an off-site copy, above.

### A backup is scheduled twice

`foxden doctor` says `... is scheduled 2 times`. Two copies of the same backup running at once damage each other.
Delete all but one of the lines it names.
