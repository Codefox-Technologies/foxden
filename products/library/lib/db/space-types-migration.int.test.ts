/**
 * Migration 0043 (space types) over a database holding every kind of space there was: a personal space, team,
 * company and client spaces (a client linked to its Fennec company, one unlinked, one Fennec made), a mirrored
 * space, a product's own space a filing made (0042, through 0042a), and an organisation with only team and client spaces, as most have. It must make the types each
 * organisation needs and no other, type every space as its kind was, carry every link, and change no other row.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { randomId } from "@codefox/shared/ids/index.ts";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { COMPANY_SPACE_TYPE, DEFAULT_SPACE_TYPES, typeColumns } from "@/lib/spaces/types";

const name = `library_types_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let client: ReturnType<typeof postgres>;
afterAll(async () => {
  await client?.end();
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
});

/** Every table's row count, but the ones 0043 adds and the runner's own. */
async function counts(c: ReturnType<typeof postgres>): Promise<Record<string, number>> {
  const tables = await c<{ t: string }[]>`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('space_types', 'space_logos', 'space_pins', 'space_type_receipts', 'schema_migrations') ORDER BY 1`;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await c.unsafe(`SELECT count(*)::int AS n FROM "${t}"`))[0]!.n);
  return out;
}

describe("migration 0043: space types", () => {
  it("makes Team spaces and Clients for every organisation, Company spaces only where one was, types every space and carries every link", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0043")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('org_all', 'all.test', 'Every kind'), ('org_b', 'b.test', 'Two types'), ('org_empty', 'empty.test', 'Nothing yet');
      INSERT INTO users (id, organisation_id, email, name, role) VALUES ('usr_a', 'org_all', 'a@all.test', 'A', 'admin'), ('usr_c', 'org_b', 'c@b.test', 'C', 'admin');
      INSERT INTO spaces (id, organisation_id, kind, slug, name, visibility, owner_id, created_by, created_channel, fennec_company_id) VALUES
        ('spc_personal', 'org_all', 'personal', 'personal-a', 'Personal', 'private', 'usr_a', NULL, 'editor', NULL),
        ('spc_team', 'org_all', 'team', 'sales', 'Sales', 'private', NULL, 'usr_a', 'editor', NULL),
        ('spc_company', 'org_all', 'company', 'handbook', 'Handbook', 'org', NULL, 'usr_a', 'editor', NULL),
        ('spc_client', 'org_all', 'client', 'northwind', 'Northwind Traders', 'org', NULL, 'usr_a', 'import', 'cmp_northwind'),
        ('spc_odd', 'org_all', 'client', 'odd', 'Odd Id Ltd', 'admins', NULL, 'usr_a', 'editor', 'not-a-cmp-id'),
        ('spc_unlinked', 'org_all', 'client', 'acme', 'Acme University', 'org', NULL, 'usr_a', 'import', NULL),
        ('spc_fennec', 'org_all', 'client', 'gamma', 'Gamma Grain', 'org', NULL, NULL, 'fennec', 'cmp_gamma'),
        ('spc_mirror', 'org_all', 'mirrored', 'docs', 'Docs', 'org', NULL, 'usr_a', 'editor', NULL),
        ('spc_b_team', 'org_b', 'team', 'ours', 'Ours', 'org', NULL, 'usr_c', 'editor', NULL),
        ('spc_b_client', 'org_b', 'client', 'globex', 'Globex', 'org', NULL, 'usr_c', 'import', 'cmp_globex');
      -- A product's own space, as a filing made it before 0043 (0042): a team space nobody made, through the suite's door.
      INSERT INTO spaces (id, organisation_id, kind, slug, name, visibility, owner_id, created_by, created_channel, fennec_company_id, suite_app) VALUES
        ('spc_suite', 'org_all', 'team', 'corsac-documents', 'Corsac', 'admins', NULL, NULL, 'suite', NULL, 'corsac');
      INSERT INTO space_members (organisation_id, space_id, user_id, space_right) VALUES ('org_all', 'spc_team', 'usr_a', 'manage'), ('org_b', 'spc_b_client', 'usr_c', 'manage');
    `);
    const before = await counts(client);
    const spacesBefore = await client`SELECT id, organisation_id, slug, name, visibility, owner_id, created_by, created_channel, created_at::text, fennec_company_id AS record FROM spaces ORDER BY id`;
    // 0043 alone: a later migration may add tables of its own (0044 does), which this does not count.
    for (const f of files.filter((f) => f.startsWith("0043_"))) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    const fresh = drizzle(client, { schema });

    // The types: each organisation's, and no more.
    // 0043's columns only: what AI may do (`agents`) is 0049's, a starting template and staleness 0062's, instructions 0077's and linking mentions 0079's, which this database has not reached.
    const { agents: _agents, startingTemplateId: _starting, staleAfterDays: _stale, instructionsTemplateId: _instructions, linkMentions: _mentions, ...columns0043 } = typeColumns;
    const types = await fresh.select({ org: schema.spaceTypes.organisationId, ...columns0043 }).from(schema.spaceTypes).orderBy(schema.spaceTypes.organisationId, schema.spaceTypes.position);
    expect(types.map((t) => [t.org, t.key, t.plural])).toEqual([
      ["org_all", "company", "Company spaces"],
      ["org_all", "team", "Team spaces"],
      ["org_all", "clients", "Clients"],
      ["org_b", "team", "Team spaces"],
      ["org_b", "clients", "Clients"],
      ["org_empty", "team", "Team spaces"],
      ["org_empty", "clients", "Clients"],
    ]);
    // What 0043 wrote is what a new organisation gets (DEFAULT_SPACE_TYPES), field for field.
    for (const t of types) {
      const { agents: _a, ...want } = t.key === "company" ? COMPANY_SPACE_TYPE : DEFAULT_SPACE_TYPES.find((d) => d.key === t.key)!;
      const { org: _, id, ...got } = t;
      expect(id).toMatch(/^spt_[0-9a-f]{16}$/);
      expect(got).toMatchObject({ ...want, holdsRooms: true, outsideSharing: true, forOneParty: want.forOneParty ?? false, linkApp: want.linkApp ?? null, linkRecordType: want.linkRecordType ?? null, emoji: null, icon: want.icon ?? null });
    }

    // Every space typed as its kind was, its link carried (an id of any shape), and nothing else about it moved.
    const typeOf = new Map(types.map((t) => [t.id, `${t.org}/${t.key}`]));
    const after = await client`SELECT id, kind, type_id, linked_record_id AS record, organisation_id, slug, name, visibility, owner_id, created_by, created_channel, created_at::text FROM spaces ORDER BY id`;
    expect(after.map((s) => [s.id, s.kind, s.type_id ? typeOf.get(s.type_id) : null, s.record])).toEqual([
      ["spc_b_client", "shared", "org_b/clients", "cmp_globex"],
      ["spc_b_team", "shared", "org_b/team", null],
      ["spc_client", "shared", "org_all/clients", "cmp_northwind"],
      ["spc_company", "shared", "org_all/company", null],
      ["spc_fennec", "shared", "org_all/clients", "cmp_gamma"],
      ["spc_mirror", "mirrored", "org_all/team", null],
      ["spc_odd", "shared", "org_all/clients", "not-a-cmp-id"],
      ["spc_personal", "personal", null, null],
      ["spc_suite", "shared", "org_all/team", null],
      ["spc_team", "shared", "org_all/team", null],
      ["spc_unlinked", "shared", "org_all/clients", null],
    ]);
    const plain = (rows: Iterable<Record<string, unknown>>) => [...rows].map(({ kind: _k, type_id: _t, ...s }) => ({ ...s }));
    expect(plain(after)).toEqual(plain(spacesBefore));
    expect(await counts(client)).toEqual(before);

    // The constraints that replaced 0004's and 0022's.
    await expect(client`UPDATE spaces SET kind = 'client' WHERE id = 'spc_team'`).rejects.toThrow(/spaces_kind_check/);
    await expect(client`UPDATE spaces SET type_id = NULL WHERE id = 'spc_team'`).rejects.toThrow(/spaces_typed/);
    await expect(client`UPDATE spaces SET linked_record_id = 'cmp_northwind' WHERE id = 'spc_unlinked'`).rejects.toThrow(/spaces_linked_record_idx/);
    await expect(client`UPDATE spaces SET created_by = 'usr_a' WHERE id = 'spc_fennec'`).rejects.toThrow(/spaces_fennec_made_shared/);
    await expect(client`UPDATE spaces SET created_by = 'usr_a' WHERE id = 'spc_suite'`).rejects.toThrow(/spaces_suite_made_shared/);
    await expect(client`UPDATE spaces SET icon = 'shelf', emoji = '🏠' WHERE id = 'spc_team'`).rejects.toThrow(/spaces_one_look/);
    await expect(client`INSERT INTO space_types (id, organisation_id, key, singular, plural, position, look, link_app, link_record_type) VALUES ('spt_x', 'org_all', 'firms', 'Firm', 'Firms', 9, 'face', 'fennec', 'company')`).rejects.toThrow(/space_types_link_idx/);
  });
});
