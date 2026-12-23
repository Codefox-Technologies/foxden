# One Postgres per box

The suite runs on one Postgres server per box, `foxden-postgres`, holding one database, one owner login and one
runtime login per product, every product included. A box with a single product is the same shape with one database on
it, so `foxden init` installs the server first and gives each product its database there. The per-product `db`
container is retired.

What stays per product: the updater's snapshot and rollback (one database), backup and restore (one database), the
logins and passwords each `.env` already holds, and the migrations. pgvector and `pg_trgm` keep working where a
product uses them.

## Why: memory on the shared box

Measured on the suite's own box (Hetzner cx43, 8 vCPU, 15.6 GB RAM), 1 December 2026:

| | |
|---|---|
| RAM | 15.6 GB total, 10.4 GB used, **swap 1.9 of 2.0 GB in use** |
| Postgres servers | 12 (11 products plus the playground suite), all 17.11, 11 on musl (alpine) and one on Debian (glibc) |
| Their memory (cgroup) | **377 MB anonymous + 761 MB page cache resident, 232 MB swapped**: about 1.37 GB in all |
| Shared memory touched | 654 MB, out of twelve 128 MB `shared_buffers` pools (1.5 GB reserved) |
| Data | 2.4 GB (Admin 899 MB, Fennec 677 MB, Library 513 MB, Arctic 125 MB, the other eight 9 to 53 MB each) |
| Backends | about 160 connections across the 12 servers |

The smallest servers (Pampas, Corsac, Culpeo, the cloud portal) each hold 18 to 21 MB resident and 12 MB swapped at
idle: the fixed cost of a server (postmaster, checkpointer, writer, catalog pages), paid twelve times.

## What it saves, honestly

- **Fixed cost of retired servers:** about 20 MB resident plus 12 MB swap each; eleven retired servers, about
  **0.35 GB**.
- **One buffer pool instead of twelve:** today's 654 MB of touched shared memory is mostly per-server catalogs and cold
  pages. One pool (512 MB when this was written) caps it and the working sets share it: about **0.15 to 0.3 GB** more, depending on load.
- **Total: roughly 0.5 to 0.65 GB**, about 40% of what Postgres holds today.
  The page-cache half is the kernel's and shrinks under pressure either way. An estimate until one box runs it.
- Beyond RAM: one server to watch, tune, back up and upgrade, instead of twelve; a new product costs a database, not
  a server.

## The shape

| Piece | File | What it is |
|---|---|---|
| The server | `compose.yml`, `pg_hba.conf` | `foxden-postgres`: the suite image (19.0 alpine plus pgvector, the binary and collations every product's `db` runs), one 1 GB pool, a 300 connection ceiling, the superuser only over the container socket |
| The operator script | `box-postgres.sh` | `up`, `provision`, `adopt`, `release`, `forget`, `upgrade`, `rollback`, `status`; one row per product in `product_facts` |
| Per product | `products/<p>/deploy/shared-db.compose.yml` | its `db` behind a profile, its services on its own network to the server, its URLs and the updater's snapshot pointed there |
| The switch | the product's `.env` | `BOX_POSTGRES=foxden-postgres` plus the overlay in `COMPOSE_FILE`; no new secret |
| The updater | `packages/updater` | snapshot target `pgbox:<container>:<db>:<owner>` |
| Backups | `scripts/backup-restore.sh` | dumps from and restores to the server when `BOX_POSTGRES` is set |
| Runtime roles | `packages/shared/src/db/roles.mjs` | the migrate one-shot's role tail works as an owner that is not a superuser |

### Every product

Every product's compose stack has an overlay, merged by Docker Compose 2.40 on the suite box (`config` only, nothing
started): the database service is gone, every URL and the snapshot name the server, and every deploy workflow already
ships the `deploy/` directory.

| Product | Database | Owner | Runtime login | Extensions | Notes |
|---|---|---|---|---|---|
| Admin | `codefox_auth` | `auth` | `admin_app` | | moves last on an existing box: every sign-in depends on it |
| Arctic | `arctic` | `arctic` | none yet | | migrates at boot, connects as the owner; builtin `C.UTF-8` locale, which `provision` copies |
| Cape | `cape` | `cape` | `cape_app` | | `engine` stops before `app` (its session is the stop proof) |
| Culpeo | `communications` | `communications` | `communications_app` | | password through `PGPASSWORD`, which the overlay leaves alone |
| Corsac | `corsac` | `corsac` | `corsac_app` | | |
| Fennec | `codefox_crm` | `crm` | `fennec_app` | `pg_trgm` | |
| Library | `library` | `library` | `library_app` | `vector` | `UPDATER_STOP_FIRST` unchanged |
| Pampas | `pampas` | `pampas` | `pampas_app` | | |

A product outside the public copy brings the same facts in its own build (`deploy/box-facts.env`, read with
`--install-dir`). No two products' role names collide. A new product's names must be checked against this list, since `provision`
reuses a role of the same name.

### Isolation between products on one server

Each product has:

- an **owner with `CREATEROLE` and nothing else**: no superuser, no `CREATEDB`. Postgres 16+ lets it create and manage
  only the roles it made (its runtime login), and refuses it any other tenant's role or any wider attribute
  (`tests/box-postgres.test.sh` and `packages/shared/tests/db-roles.int.test.ts` check both on a real server). No
  product container ever holds the server's superuser password.
- **`CONNECT` on its own database only**, revoked from PUBLIC, and none on `postgres` or `template1`.
- **its own Docker network** to the server, `internal`, so no product's containers see another's.

What this does not protect against is the same as today: the box updater mounts the Docker socket, which is root
on the box. A Postgres privilege-escalation CVE would reach every tenant at once, where today it reaches one.

## Snapshot and rollback stay per product

The updater's rollback was already one database: drop, create, restore. On the server (`pgbox:`):

1. It checks the server is running and **never starts, stops or recreates it** (a stopped server refuses the update,
   nothing applied).
2. It dumps the product's database **as the product's owner**.
3. On rollback it stops the product's own services, then the server's superuser does only what an owner cannot: notes
   the database's extensions, drops it (`WITH (FORCE)` ends only that database's sessions), creates it owned by the
   owner, shuts it to PUBLIC, and puts the same extensions back. **The owner replays the dump**, minus the extension
   entries: a tenant's dump never runs with more rights than the tenant has.
4. The migrate one-shot then grants the runtime login back, as it does on every start.

Other products are neither stopped nor touched. `packages/updater/tests/contract.sh` pins the order, and the exact
restore script was run against a real Postgres 17.11 with pgvector: rows written after the snapshot are gone;
ownership, grants, comments and an HNSW index come back.

## Backup and restore stay per product

`scripts/backup-restore.sh` (the body Admin, Culpeo, Corsac, Fennec and Pampas share) dumps from the server as the
owner when `BOX_POSTGRES` is set, and restores the same way the updater does: the superuser recreates the empty
database and its extensions, the owner replays the dump. The artifacts, schedule and off-site copy do not change.
**Not done yet:** Arctic, Cape and Library (and one private product) have backup scripts of their own that still `exec` into their own
database service; each needs the same two seams before it moves.

## Blast radius of a shared restart or upgrade

| Event | Today | On the box server |
|---|---|---|
| Crash, OOM, config change, minor bump | one product's database down for seconds | every product's, for seconds; apps reconnect |
| Major upgrade (17 to 19) | each product on its own schedule | `box-postgres.sh upgrade`: one dump and restore of every database, one window |
| A runaway query, bloat, connection leak | its own server | shared CPU, I/O and WAL; contained by each runtime login's `CONNECTION LIMIT` and the 300 ceiling |
| Disk full | that product | every product |
| Box reboot | each stack starts alone | products crash-loop until the server is healthy (seconds); `restart: unless-stopped` recovers them |

With every product on it, the server is as critical as Admin already is (every sign-in goes through Admin's
database), so three things come with it: `foxden doctor` checks the server's health and disk floor first; the server
is never touched by a product's update (the updater refuses rather than start it); and a major upgrade is a planned
window (next section).

## Moving to a new Postgres major

A new major never arrives by a re-pin alone: `up` refuses while the image in `compose.yml` is of another major than the
data. Copy this directory's new version over `/opt/foxden-postgres/src`, then, in a quiet hour:

```bash
/opt/foxden-postgres/src/box-postgres.sh upgrade     # every product is down until it finishes
/opt/foxden-postgres/src/box-postgres.sh rollback    # back to the server from before it
```

`upgrade` stops every container connected through a tenant network, dumps and restores every database into a **new
volume** (`foxden-postgres-pg19-<stamp>`), compares every table's rows, every sequence, role and object on the two
servers, and only then points `.env` (`BOX_POSTGRES_VOLUME`) at the new volume and starts the products again. It never
runs `pg_upgrade`: a restore builds the system catalogs afresh, where `pg_upgrade` carries any damage across.

The old volume is left as it was, with `compose.yml.pre-upgrade` and `.env.pre-upgrade` beside it. `rollback` goes back
to them, so **anything written since the upgrade is not in the server it returns to**. Delete the old volume by hand
once the new server has proved itself.

Before the window: take a fresh backup of every product and a snapshot of the box, pause the updaters, and check that no
call or meeting is running. Ship the products' new compose files close to it: their restore drills run the image those
files name, and an older `pg_restore` may refuse a newer server's dump.

## Settings

Each is a line in `/opt/foxden-postgres/.env`, read when the server starts:

| Key | Default |
|---|---|
| `BOX_POSTGRES_SHARED_BUFFERS` | `1GB` |
| `BOX_POSTGRES_EFFECTIVE_CACHE_SIZE` | `4GB` |
| `BOX_POSTGRES_MAX_CONNECTIONS` | `300` |
| `BOX_POSTGRES_VOLUME` | `foxden-postgres-pg`; `upgrade` sets it |

`maintenance_work_mem` (256 MB), `random_page_cost` (1.1, for NVMe disks) and `wal_compression` (lz4) are fixed in
`compose.yml`. The defaults suit a 16 GB box; a smaller one wants a smaller pool.

## pgvector, and the one glibc server

One product runs `pgvector/pgvector` on Debian (glibc, `en_US.utf8`). The server is alpine (musl) with pgvector built in,
the image Library already runs. Moving it is a dump and restore, which rebuilds every index under the new collation
(safe; a copied data directory would not be), but text may sort differently in places, so its move includes a check
of its ordered queries. `vector` is untrusted: `provision` creates it as the superuser before the owner restores,
and both rollback paths recreate it. Library (`vector`) and Fennec (`pg_trgm`, trusted) follow the same path.

## Rollout

1. **This change:** the server, the script, an overlay for every product, `pgbox:` in the updater, box mode in the
   shared backup body, and the role tail as a non-superuser owner.
2. **The CLI** (`tools/foxden`, not built): `foxden init` brings up `foxden-postgres` before the first product and
   runs `provision` for each one it installs (role, database, network), writing `BOX_POSTGRES` and the overlay into
   that product's `.env`; `doctor`, `db status` and `restart` read `BOX_POSTGRES` and `COMPOSE_FILE` (today `restart`
   runs only the manifest's compose files and would start a moved product's stale own `db`); the restore drill learns the server. The four product-owned backup scripts
   get their seams.
3. **Existing boxes, one product at a time:** `adopt` moves a running product (a minute or two of downtime each).
   Order on the suite box: Pampas, Corsac, Culpeo, Cape, Library, Fennec, the glibc product (after its sort
   check), Arctic (between meetings), Admin last. Then the playground suite and every single-product box, which holds
   one database.
4. **Make it the only shape:** each product's base compose file loses its database service and points its URLs at the
   server, and the overlays are deleted. After this step the way back is a backup restored into a server of its own,
   not `release`.

```bash
sudo mkdir -p /opt/foxden-postgres && sudo cp -r packages/postgres/box /opt/foxden-postgres/src
/opt/foxden-postgres/src/box-postgres.sh up              # once per box
/opt/foxden-postgres/src/box-postgres.sh adopt pampas    # per product
```

`adopt` refuses unless the product's build ships its overlay and the server is healthy, then: stops the product's
writers, dumps its database, provisions the role, database (with the source's locale and extensions) and
network, restores as the owner, compares every table's exact row count on the two servers, keeps the old `.env` beside
the new one, sets the two lines, starts the product (migrate first) and stops its own database, **keeping its volume**.

## Rollback (until step 4)

```bash
box-postgres.sh release pampas    # dump from the server, restore into its own db, unset the two lines, start it
box-postgres.sh forget pampas     # later, once happy: drop its database, owner and runtime login, and its network
```

`release` writes nothing until the dump is taken, compares row counts before it touches `.env`, and leaves the
server's copy until `forget`. Undoing the whole change is releasing every product and stopping the server.

## What was verified

- `tests/box-postgres.test.sh`: adopt, refusals, release and forget against two real Postgres 17.11 servers with
  pgvector (26 checks).
- Pampas's 22 real migrations and its runtime-role tail, twice, as the non-superuser owner on a provisioned database;
  the second run fails on `main` ("permission denied to alter role") and passes with the `roles.mjs` change.
- `packages/updater/tests/contract.sh`: 375 checks, 21 of them for `pgbox:`.
- Every overlay merged by Docker Compose 2.40 on the suite box (`config` only): the database service gone, no URL
  left on the old host, the snapshot on the server; without the overlay, every service list is unchanged.

**Not verified:** a real `adopt` with Docker (networks, `compose up`, the box updater end to end), box-mode backup
against a live server, the glibc product's ordering under musl, and the RAM saving itself.
