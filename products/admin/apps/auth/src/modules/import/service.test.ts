import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  type Counts,
  type ImportProblemCode,
  type ImportStore,
  type PendingWrites,
  type SourceRow,
  type StateKeys,
  digestSourceRows,
  planImport,
  renderSummary,
  runImport,
} from "./service";

/**
 * The importer is the one piece of this service that touches the two live
 * products, so the tests are written to prove absence, not presence: that a
 * dry run wrote nothing, that a refusal wrote nothing, that a second apply
 * wrote nothing, and that the sources cannot be written at all.
 *
 * "Wrote nothing" is asserted two ways on purpose — a `select count(*)`
 * before and after against a real relational store, *and* an empty recording
 * of write calls. The first would still pass if a write inserted and rolled
 * back; the second would still pass if a write bypassed the store. Together
 * they do not.
 */

const HOME_ORG = "org_codefox_ai"; // orgIdForDomain("codefox.ai")
const CLIENT_ORG = "org_acme_test"; // orgIdForDomain("acme.test")

/**
 * `ImportStore` over an in-memory SQLite database carrying the three unique
 * indexes that make this import safe.
 *
 * SQLite rather than a hand-written fake because the properties under test are
 * *relational*: idempotence is "the second insert violates
 * `app_grants_live_uq`", and a conflict is "this product account is already
 * bound". A fake that returned maps would be asserting that the test's own
 * bookkeeping works. The real Postgres DDL is proven separately by
 * `tests/integration/schema.test.ts`; what is mirrored here is the constraint
 * behaviour those indexes are chosen for.
 */
interface MemoryStore extends ImportStore {
  readonly writeCalls: PendingWrites[];
  rowCounts(): Counts;
  seedOrg(id: string, kind: "home" | "client"): void;
  seedIdentity(row: { id: string; email: string; orgId: string; status?: string; kind?: string }): void;
  seedLink(row: { id: string; identityId: string; app: AppId; externalUserId: string }): void;
  seedGrant(row: { id: string; identityId: string; app: AppId; role: string }): void;
  close(): void;
}

const DDL = `
  pragma foreign_keys = on;
  create table orgs (
    id text primary key,
    name text not null,
    domain text unique,
    kind text not null,
    auto_provision integer not null default 0
  );
  create table identities (
    id text primary key,
    email text not null unique,
    name text,
    image text,
    status text not null default 'active',
    kind text not null default 'person',
    org_id text not null references orgs(id)
  );
  create table app_identities (
    id text primary key,
    identity_id text not null references identities(id),
    app text not null,
    external_user_id text not null
  );
  create unique index app_identities_app_external_uq on app_identities(app, external_user_id);
  create unique index app_identities_identity_app_uq on app_identities(identity_id, app);
  create table app_grants (
    id text primary key,
    identity_id text not null references identities(id),
    app text not null,
    role text not null,
    revoked_at text
  );
  create unique index app_grants_live_uq on app_grants(identity_id, app) where revoked_at is null;
`;

function memoryStore(): MemoryStore {
  const db = new DatabaseSync(":memory:");
  db.exec(DDL);
  const writeCalls: PendingWrites[] = [];

  const all = (sql: string, params: SQLInputValue[] = []) => db.prepare(sql).all(...params);
  const count = (table: string) => {
    const row = db.prepare(`select count(*) as n from ${table}`).get();
    return Number(row?.n ?? 0);
  };
  const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

  return {
    writeCalls,

    rowCounts: () => ({
      orgs: count("orgs"),
      identities: count("identities"),
      appIdentities: count("app_identities"),
      grants: count("app_grants"),
    }),

    seedOrg(id, kind) {
      db.prepare("insert into orgs (id, name, domain, kind) values (?, ?, ?, ?)").run(
        id,
        id,
        id.replace(/^org_/, "").replace(/_/g, "."),
        kind,
      );
    },
    seedIdentity(row) {
      db.prepare(
        "insert into identities (id, email, org_id, status, kind) values (?, ?, ?, ?, ?)",
      ).run(row.id, row.email, row.orgId, row.status ?? "active", row.kind ?? "person");
    },
    seedLink(row) {
      db.prepare(
        "insert into app_identities (id, identity_id, app, external_user_id) values (?, ?, ?, ?)",
      ).run(row.id, row.identityId, row.app, row.externalUserId);
    },
    seedGrant(row) {
      db.prepare("insert into app_grants (id, identity_id, app, role) values (?, ?, ?, ?)").run(
        row.id,
        row.identityId,
        row.app,
        row.role,
      );
    },

    async readState(keys: StateKeys) {
      const orgIds = new Set<string>();
      if (keys.orgIds.length > 0) {
        for (const row of all(
          `select id from orgs where id in (${placeholders(keys.orgIds.length)})`,
          [...keys.orgIds],
        )) {
          orgIds.add(String(row.id));
        }
      }

      const identities = new Map<string, { id: string; orgId: string; status: string; kind: string }>();
      if (keys.emails.length > 0) {
        for (const row of all(
          `select id, email, org_id, status, kind from identities where email in (${placeholders(keys.emails.length)})`,
          [...keys.emails],
        )) {
          identities.set(String(row.email), {
            id: String(row.id),
            orgId: String(row.org_id),
            status: String(row.status),
            kind: String(row.kind),
          });
        }
      }
      const identityIds = [...identities.values()].map((i) => i.id);

      const linkByExternal = new Map<string, string>();
      for (const key of keys.externals) {
        const row = db
          .prepare("select identity_id from app_identities where app = ? and external_user_id = ?")
          .get(key.app, key.externalUserId);
        if (row) linkByExternal.set(`${key.app}:${key.externalUserId}`, String(row.identity_id));
      }

      const linkByIdentity = new Map<string, string>();
      const liveGrants = new Map<string, string>();
      if (identityIds.length > 0) {
        const marks = placeholders(identityIds.length);
        for (const row of all(
          `select identity_id, app, external_user_id from app_identities where identity_id in (${marks})`,
          identityIds,
        )) {
          linkByIdentity.set(`${String(row.identity_id)}:${String(row.app)}`, String(row.external_user_id));
        }
        for (const row of all(
          `select identity_id, app, role from app_grants where revoked_at is null and identity_id in (${marks})`,
          identityIds,
        )) {
          liveGrants.set(`${String(row.identity_id)}:${String(row.app)}`, String(row.role));
        }
      }

      return { orgIds, identities, linkByExternal, linkByIdentity, liveGrants };
    },

    async applyWrites(writes: PendingWrites) {
      writeCalls.push(writes);
      db.exec("begin");
      try {
        for (const org of writes.orgs) {
          db.prepare(
            "insert into orgs (id, name, domain, kind, auto_provision) values (?, ?, ?, ?, 0)",
          ).run(org.id, org.name, org.domain, org.kind);
        }
        for (const identity of writes.identities) {
          db.prepare(
            "insert into identities (id, email, name, image, org_id) values (?, ?, ?, ?, ?)",
          ).run(identity.id, identity.email, identity.name, identity.image, identity.orgId);
        }
        for (const link of writes.appIdentities) {
          db.prepare(
            "insert into app_identities (id, identity_id, app, external_user_id) values (?, ?, ?, ?)",
          ).run(link.id, link.identityId, link.app, link.externalUserId);
        }
        for (const grant of writes.grants) {
          db.prepare("insert into app_grants (id, identity_id, app, role) values (?, ?, ?, ?)").run(
            grant.id,
            grant.identityId,
            grant.app,
            grant.role,
          );
        }
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
      return {
        orgs: writes.orgs.length,
        identities: writes.identities.length,
        appIdentities: writes.appIdentities.length,
        grants: writes.grants.length,
      };
    },

    close: () => db.close(),
  };
}

const stores: MemoryStore[] = [];
function freshStore(): MemoryStore {
  const store = memoryStore();
  // The home org always exists before an import: the importer refuses to create
  // one, because `orgs_single_home` makes "which org is home" a database fact
  // and an operator decision, not something a seeding script infers.
  store.seedOrg(HOME_ORG, "home");
  stores.push(store);
  return store;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
});

function recallRow(over: Partial<SourceRow> = {}): SourceRow {
  return {
    app: "recall",
    externalUserId: "usr_a1b2c3d4e5f60718", // Arctic's shape: usr_<16 hex>
    email: "ada@codefox.ai",
    name: "Ada Lovelace",
    image: null,
    role: "member",
    sourceOrgId: HOME_ORG,
    disabled: false,
    ...over,
  };
}

function fennecRow(over: Partial<SourceRow> = {}): SourceRow {
  return {
    app: "fennec",
    externalUserId: "usr_0k3m1x8qrtvwy4bc", // Fennec's shape: usr_<base32 newId>
    email: "grace@codefox.ai",
    name: "Grace Hopper",
    image: null,
    role: "member",
    sourceOrgId: null, // Fennec has no org column at all.
    disabled: false,
    ...over,
  };
}

/** Both products, one clean population. */
function healthyRows(): SourceRow[] {
  return [
    recallRow(),
    recallRow({
      externalUserId: "usr_00112233445566ff",
      email: "grace@codefox.ai",
      name: "Grace Hopper",
      role: "admin",
    }),
    fennecRow(),
    fennecRow({
      externalUserId: "usr_0zzz1x8qrtvwy4bd",
      email: "kat@codefox.ai",
      name: "Katherine Johnson",
      role: "admin",
    }),
  ];
}

const run = (rows: readonly SourceRow[], store: ImportStore, apply = false) =>
  runImport({ rows, homeOrgId: HOME_ORG, store, apply, now: new Date("2026-07-28T09:00:00Z") });

function codes(problems: readonly { code: ImportProblemCode }[]): ImportProblemCode[] {
  return problems.map((p) => p.code);
}

describe("dry run is the default", () => {
  it("no --apply writes zero rows", async () => {
    const store = freshStore();
    const before = store.rowCounts();

    const result = await run(healthyRows(), store);

    expect(result.exitCode).toBe(0);
    expect(result.report.mode).toBe("dry-run");
    expect(store.rowCounts()).toEqual(before);
    expect(store.writeCalls).toHaveLength(0);
    // ...and it is a dry run of something, not of nothing.
    expect(result.report.pending).toEqual({
      orgs: 0, // only codefox.ai appears, and its org is already there
      identities: 3,
      appIdentities: 4,
      grants: 4,
    });
    expect(result.report.applied).toBeNull();
  });

  it("the dry-run summary says nothing was written and names the next step", async () => {
    const store = freshStore();
    const result = await run(healthyRows(), store);
    expect(result.summary).toContain("DRY-RUN");
    expect(result.summary).toContain("Nothing was written");
    expect(result.summary).toContain("--apply");
  });
});

describe("--apply is idempotent", () => {
  it("running --apply twice changes nothing the second time", async () => {
    const store = freshStore();
    const rows = healthyRows();

    const first = await run(rows, store, true);
    expect(first.exitCode).toBe(0);
    expect(first.report.applied).toEqual({
      orgs: 0,
      identities: 3,
      appIdentities: 4,
      grants: 4,
    });
    const afterFirst = store.rowCounts();
    expect(afterFirst).toEqual({ orgs: 1, identities: 3, appIdentities: 4, grants: 4 });

    const second = await run(rows, store, true);

    expect(second.exitCode).toBe(0);
    expect(store.rowCounts()).toEqual(afterFirst);
    expect(second.report.applied).toEqual({ orgs: 0, identities: 0, appIdentities: 0, grants: 0 });
    expect(second.report.skipped).toEqual({
      orgs: 1,
      identities: 3,
      appIdentities: 4,
      grants: 4,
    });
  });

  it("a re-import never overwrites a grant role that differs here", async () => {
    // `app_grants.role` is source of truth (amendment G8), so a re-run of a
    // one-time seeding script must not undo a promotion or demotion made in the
    // console. It reports the difference and leaves the row alone.
    const store = freshStore();
    const rows = healthyRows();
    await run(rows, store, true);
    const afterFirst = store.rowCounts();

    const promoted = rows.map((r) =>
      r.app === "recall" && r.email === "ada@codefox.ai" ? { ...r, role: "admin" } : r,
    );
    const second = await run(promoted, store, true);

    expect(second.exitCode).toBe(0);
    expect(store.rowCounts()).toEqual(afterFirst);
    expect(second.report.applied).toEqual({ orgs: 0, identities: 0, appIdentities: 0, grants: 0 });
    expect(second.report.warnings.map((w) => w.code)).toContain("role_differs_from_existing_grant");
  });
});

describe("the product databases are never written", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
  });

  it("attack: source mutation — a read-only SQLite handle refuses every write", () => {
    // The importer's whole safety story for Arctic rests on this one option. If
    // `readOnly` were dropped in a refactor the handle would happily UPDATE the
    // product's users table, so the refusal is asserted rather than assumed.
    const dir = mkdtempSync(join(tmpdir(), "recall-src-"));
    dirs.push(dir);
    const file = join(dir, "recall.db");

    const writable = new DatabaseSync(file);
    // The fixture has to exist, not survive a power cut. Synced, its two writes
    // were eight fsyncs, and on a busy CI box they took six seconds.
    writable.exec("pragma synchronous = off");
    writable.exec("create table users (id text primary key, email text, role text)");
    writable.prepare("insert into users values (?, ?, ?)").run("usr_1", "ada@codefox.ai", "member");
    writable.close();

    const checksum = () => createHash("sha256").update(readFileSync(file)).digest("hex");
    const before = checksum();

    const readonly = new DatabaseSync(file, { readOnly: true });
    expect(readonly.prepare("select id, email, role from users").all()).toHaveLength(1);
    expect(() => readonly.prepare("update users set role = 'admin'").run()).toThrow(/readonly/i);
    expect(() => readonly.exec("delete from users")).toThrow(/readonly/i);
    readonly.close();

    expect(checksum()).toBe(before);
  });

  it("attack: source mutation — the importer never writes back to the rows it was handed", async () => {
    // In-place normalization (lowercasing an email, trimming a name) is how an
    // importer accidentally edits a product's row when the caller passed live
    // objects. Frozen inputs make that a thrown TypeError, not a silent edit.
    const store = freshStore();
    const rows = healthyRows().map((r) => Object.freeze({ ...r }));
    Object.freeze(rows);
    const digestBefore = digestSourceRows(rows);

    const result = await run(rows, store, true);

    expect(result.exitCode).toBe(0);
    expect(digestSourceRows(rows)).toBe(digestBefore);
    expect(rows[0]?.email).toBe("ada@codefox.ai");
  });

  it("the row digest is order-independent, so a re-read proves the same input", () => {
    const rows = healthyRows();
    expect(digestSourceRows([...rows].reverse())).toBe(digestSourceRows(rows));
    expect(digestSourceRows([...rows.slice(1)])).not.toBe(digestSourceRows(rows));
  });
});

/**
 * Every one of these asserts the same three things: the exit code is non-zero,
 * the store recorded no write call, and the row counts are byte-identical
 * before and after. A refusal that wrote "just the unambiguous rows" would be
 * worse than no import at all — the operator could no longer tell which half of
 * the identity table is real.
 */
async function expectRefusal(
  rows: readonly SourceRow[],
  expected: ImportProblemCode,
  store: MemoryStore = freshStore(),
) {
  const before = store.rowCounts();
  const result = await run(rows, store, true); // --apply, and it still writes nothing
  expect(result.exitCode).not.toBe(0);
  expect(codes(result.report.problems)).toContain(expected);
  expect(store.writeCalls).toHaveLength(0);
  expect(store.rowCounts()).toEqual(before);
  expect(result.report.applied).toBeNull();
  expect(result.summary).toContain("REFUSED");
  return result;
}

describe("fails closed on every ambiguity class", () => {
  it("class 1: a duplicate external_user_id within an app is refused", async () => {
    // Two Arctic rows claiming one product account. One identity cannot hold
    // both, and choosing between them is a guess about who owns the account.
    const rows = [
      recallRow(),
      recallRow({ email: "eve@codefox.ai", name: "Eve Adams" }),
    ];
    await expectRefusal(rows, "duplicate_external_id");
  });

  it("class 2: the same email in both products with conflicting names is refused", async () => {
    // Matching email addresses are not proof of identity — the address may have
    // been reassigned to a new employee in one product and not the other.
    const rows = [
      recallRow({ email: "sam@codefox.ai", name: "Sam Carter" }),
      fennecRow({ email: "sam@codefox.ai", name: "Samantha Reyes" }),
    ];
    const result = await expectRefusal(rows, "name_conflict");
    expect(result.report.problems[0]?.detail).toContain("same person");
  });

  it("class 3: a freemail domain is refused and told to use an invitation", async () => {
    // A domain-derived org over gmail.com would put every Gmail user who ever
    // signed in into one shared tenant reading each other's data.
    const rows = [recallRow({ email: "someone@gmail.com", sourceOrgId: "org_gmail_com" })];
    const result = await expectRefusal(rows, "freemail_domain");
    expect(result.report.problems[0]?.detail).toContain("invitation");
  });

  it("class 4: an org id disagreeing with orgIdForDomain is refused", async () => {
    // Arctic carries users.org_id. If it disagrees with the domain, either the
    // domain moved or the row is stale, and both need a human.
    const rows = [recallRow({ sourceOrgId: "org_somewhere_else" })];
    await expectRefusal(rows, "org_id_mismatch");
  });

  it("class 5: a row that maps to no identity is refused", async () => {
    await expectRefusal([recallRow({ email: "not-an-address" })], "unmapped_row");
  });

  it("class 5: two accounts in one app for one email map to two rows, not one identity", async () => {
    const rows = [
      recallRow(),
      recallRow({ externalUserId: "usr_ffffffffffffffff" }), // same email, second account
    ];
    await expectRefusal(rows, "unmapped_row");
  });

  it("importing a fennec grant for a client-org identity is refused (cross-org app grant)", async () => {
    // Class 6, and the reason `HOME_ORG_ONLY_APPS` exists. Fennec has zero
    // tenancy columns — `getDeal` is `where(eq(deals.id, id))` with no scoping
    // predicate — so a `fennec` grant to a client-org identity is not access to
    // that client's CRM, it is total access to Codefox's own deals, contacts and
    // notes, including every other client's records. `isGrantable` refuses it
    // here, at grant creation, and again at assertion issuance (amendment G2);
    // this is the importer's third of those three, never a substitute.
    const rows = [
      fennecRow({
        email: "contractor@acme.test",
        name: "Rae Contractor",
        role: "admin",
      }),
    ];
    const result = await expectRefusal(rows, "cross_org_app");
    expect(result.report.problems[0]?.detail).toContain("home org");
    expect(result.report.problems[0]?.detail).toContain(CLIENT_ORG);
  });

  it("class 6 also refuses a client-org fennec account that is already disabled", async () => {
    // A disabled account produces no grant, so it would slip past a check that
    // only guarded grant rows — but the app_identities mapping itself is what a
    // later console grant would attach to. Refuse the mapping, not just the grant.
    const rows = [
      fennecRow({ email: "gone@acme.test", name: "Gone Away", disabled: true }),
    ];
    await expectRefusal(rows, "cross_org_app");
  });

  it("collects every problem in one pass instead of stopping at the first", async () => {
    // An operator fixing these has to go into two production databases. Making
    // them do that once per problem is how a migration takes a week.
    const rows = [
      recallRow({ email: "someone@gmail.com", sourceOrgId: "org_gmail_com" }),
      recallRow({ externalUserId: "usr_bbbbbbbbbbbbbbbb", sourceOrgId: "org_wrong" }),
      fennecRow({ email: "contractor@acme.test", name: "Rae", role: "admin" }),
    ];
    const result = await expectRefusal(rows, "freemail_domain");
    expect(new Set(codes(result.report.problems))).toEqual(
      new Set(["freemail_domain", "org_id_mismatch", "cross_org_app"]),
    );
  });
});

describe("roles are stored verbatim per app", () => {
  it("one person's two apps keep their own roles — neither is copied onto the other", async () => {
    // The single most dangerous thing a cross-product importer could do is
    // decide that one app's word means the same thing in another. Since
    // Fennec's migration 0059 the two products even SPELL their top role the
    // same, which makes the hazard harder to see, not smaller: Arctic's `admin`
    // administers meetings, Fennec's administers the company's whole CRM, and a
    // row that carried one app's role into the other's grant would look
    // completely unremarkable in a diff.
    //
    // So the assertion is per-app and asymmetric on purpose: this person is an
    // admin in Fennec and only a member in Arctic, and must come out that way.
    const store = freshStore();
    const rows = [
      fennecRow({ email: "ken@codefox.ai", name: "Ken Thompson", role: "admin" }),
      recallRow({ email: "ken@codefox.ai", name: "Ken Thompson", role: "member" }),
    ];

    const result = await run(rows, store, true);
    expect(result.exitCode).toBe(0);

    const planned = planImport({ rows, homeOrgId: HOME_ORG });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const grants = planned.plan.grants.map((g) => ({ app: g.app, role: g.role }));
    expect(grants).toEqual(
      expect.arrayContaining([
        { app: "fennec", role: "admin" },
        { app: "recall", role: "member" },
      ]),
    );
    // Neither row's role leaked into the other's grant.
    expect(grants.filter((g) => g.app === "recall").map((g) => g.role)).toEqual(["member"]);
    expect(grants.filter((g) => g.app === "fennec").map((g) => g.role)).toEqual(["admin"]);
  });

  it("attack: cross-app role smuggling — a word from another app's vocabulary is refused", async () => {
    // `owner` is a real role — it is the console's own (`management`), and it
    // was Fennec's until migration 0059. Accepting it here because it is valid
    // *somewhere* is exactly the mapping this design forbids, and it would store
    // a word neither product's own checks ever match.
    await expectRefusal([recallRow({ role: "owner" })], "role_unknown");
    await expectRefusal([fennecRow({ role: "owner" })], "role_unknown");
  });

  it("a role outside every vocabulary is refused, with the accepted words named", async () => {
    const result = await expectRefusal([recallRow({ role: "superuser" })], "role_unknown");
    expect(result.report.problems[0]?.detail).toContain("admin");
    expect(result.report.problems[0]?.detail).toContain("member");
  });
});

describe("external ids are imported verbatim", () => {
  it("keeps each product's own id shape untouched", async () => {
    const rows = healthyRows();
    const planned = planImport({ rows, homeOrgId: HOME_ORG });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;

    const external = planned.plan.appIdentities.map((a) => a.externalUserId).sort();
    expect(external).toEqual(rows.map((r) => r.externalUserId).sort());
    // Arctic's usr_<16 hex> and Fennec's usr_<base32> both survive as-is; no
    // foreign key in either product is ever rewritten.
    expect(external).toContain("usr_a1b2c3d4e5f60718");
    expect(external).toContain("usr_0k3m1x8qrtvwy4bc");
  });

  it("a disabled product account keeps its mapping and gets no grant", async () => {
    const store = freshStore();
    const rows = [fennecRow({ email: "left@codefox.ai", name: "Lee Left", disabled: true })];

    const result = await run(rows, store, true);

    expect(result.exitCode).toBe(0);
    expect(store.rowCounts()).toMatchObject({ identities: 1, appIdentities: 1, grants: 0 });
  });

  it("attack: account takeover by re-link — an external id already bound elsewhere is refused", async () => {
    // If `usr_...` were re-pointed at a different identity, that person would
    // redeem assertions for someone else's Arctic account. The unique index
    // would catch it at INSERT; refusing before the write means the report says
    // *why* rather than surfacing a constraint name.
    const store = freshStore();
    store.seedIdentity({ id: "idn_existing", email: "someone.else@codefox.ai", orgId: HOME_ORG });
    store.seedLink({
      id: "aid_existing",
      identityId: "idn_existing",
      app: "recall",
      externalUserId: "usr_a1b2c3d4e5f60718",
    });

    await expectRefusal([recallRow()], "existing_link_conflict", store);
  });

  it("attack: silent re-home — an identity already in another org is refused", async () => {
    const store = freshStore();
    store.seedOrg(CLIENT_ORG, "client");
    store.seedIdentity({ id: "idn_moved", email: "ada@codefox.ai", orgId: CLIENT_ORG });

    await expectRefusal([recallRow()], "existing_identity_org_mismatch", store);
  });

  it("attack: suspension laundering — a suspended identity is not re-granted by a re-import", async () => {
    // An admin suspends someone; a re-run of the import must not hand their
    // access back because the product row still exists.
    const store = freshStore();
    store.seedIdentity({
      id: "idn_susp",
      email: "ada@codefox.ai",
      orgId: HOME_ORG,
      status: "suspended",
    });

    await expectRefusal([recallRow()], "existing_identity_suspended", store);
  });

  it("attack: agent capture — a product row at an agent's address does not link or grant it", async () => {
    // An agent is made in the console and is member-only; a product account
    // that shares its address (an admin row, say) must not be folded into it.
    const store = freshStore();
    store.seedIdentity({ id: "idn_fox", email: "ada@codefox.ai", orgId: HOME_ORG, kind: "agent" });

    await expectRefusal([recallRow()], "existing_identity_is_agent", store);
  });
});

describe("orgs", () => {
  it("creates a client org for a domain it has never seen, and never auto-provisions it", async () => {
    const store = freshStore();
    // Arctic-only: recall IS grantable to a client org, unlike fennec.
    const rows = [
      recallRow({
        email: "dev@acme.test",
        name: "Dana Dev",
        sourceOrgId: CLIENT_ORG,
      }),
    ];

    const result = await run(rows, store, true);

    expect(result.exitCode).toBe(0);
    expect(result.report.applied).toEqual({
      orgs: 1,
      identities: 1,
      appIdentities: 1,
      grants: 1,
    });
    const planned = planImport({ rows, homeOrgId: HOME_ORG });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.plan.orgs).toEqual([
      { id: CLIENT_ORG, name: "Acme", domain: "acme.test", kind: "client" },
    ]);
  });

  it("refuses rather than inventing the home org", async () => {
    // `orgs_single_home` makes a second home org an INSERT error, and which org
    // is home is an operator decision in HOME_ORG_ID — never something a
    // seeding script infers from whichever domain it read first.
    const store = memoryStore(); // deliberately not seeded
    stores.push(store);
    await expectRefusal(healthyRows(), "home_org_missing", store);
  });
});

describe("the report", () => {
  it("is machine-readable, marked sensitive, and carries a code for every problem", async () => {
    const store = freshStore();
    const result = await run([recallRow({ email: "x@gmail.com", sourceOrgId: null })], store);

    expect(result.report).toMatchObject({
      tool: "import-from-products",
      reportVersion: 1,
      mode: "dry-run",
      ok: false,
      exitCode: 1,
      sensitive: true,
      homeOrgId: HOME_ORG,
      rowsRead: 1,
    });
    expect(JSON.parse(JSON.stringify(result.report))).toEqual(result.report);
    for (const problem of result.report.problems) {
      expect(typeof problem.code).toBe("string");
      expect(problem.detail.length).toBeGreaterThan(0);
    }
  });

  it("the human summary names every refusal and never claims a write happened", async () => {
    const store = freshStore();
    const result = await run([recallRow({ role: "superuser" })], store, true);
    const summary = renderSummary(result.report);
    expect(summary).toContain("REFUSED");
    expect(summary).toContain("role_unknown");
    expect(summary).toContain("nothing was written");
  });

  it("an empty source set is a valid, empty, successful run", async () => {
    const store = freshStore();
    const before = store.rowCounts();
    const result = await run([], store, true);
    expect(result.exitCode).toBe(0);
    expect(store.rowCounts()).toEqual(before);
    expect(result.report.applied).toEqual({ orgs: 0, identities: 0, appIdentities: 0, grants: 0 });
  });

  it("planned ids are prefixed and unique", () => {
    const planned = planImport({ rows: healthyRows(), homeOrgId: HOME_ORG });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const ids = [
      ...planned.plan.identities.map((i) => i.id),
      ...planned.plan.appIdentities.map((a) => a.id),
      ...planned.plan.grants.map((g) => g.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(planned.plan.identities.every((i) => i.id.startsWith("idn_"))).toBe(true);
    expect(planned.plan.appIdentities.every((a) => a.id.startsWith("aid_"))).toBe(true);
    expect(planned.plan.grants.every((g) => g.id.startsWith("grt_"))).toBe(true);
    // Org ids stay derived and human-writable, never generated.
    expect(planned.plan.orgs.map((o) => o.id)).toEqual([HOME_ORG]);
  });
});
