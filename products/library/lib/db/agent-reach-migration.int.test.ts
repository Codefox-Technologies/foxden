/**
 * Migration 0049 (what AI may do per space type, ruling D3) on a database as an install has it at 0046: an
 * organisation's agent and people, a space Fennec's event made, a space the agent made over MCP, team spaces where a
 * manager gave the agent the edit right with "AI edits save at once" off and on, a private space without it, and a
 * personal space. After the upgrade every type reads as `suggest` (its new column left unset, 0049 rewriting no row),
 * no space or member row moves, and every agent and
 * person can do exactly what they could before, through the write path itself: a reader suggests, an editor without
 * the switch suggests (a new page refused), an editor with it saves, and a space it cannot read stays unseen.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { createDocPage } from "@/lib/mcp/save";
import { listSpaces } from "@/lib/spaces/access";
import { listSpaceTypes } from "@/lib/spaces/types";
import { pageAccess, type Actor } from "@/lib/write/access";
import { writeOrPropose } from "@/lib/write/write";

const name = `library_reach_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let client: ReturnType<typeof postgres>;
afterAll(async () => {
  await client?.end();
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
});

const ORG = "org_reach";
const admin = "usr_admin";
const person: Actor = { id: "usr_member", kind: "person" };
const agent: Actor = { id: "usr_agent", kind: "agent" };
/** Each space as an install has it at 0046, and the doc page in it. */
const SPACES = ["fennec", "agents", "team_off", "team_on", "secret", "personal"] as const;
type Space = (typeof SPACES)[number];
const spaceId = (s: Space) => `spc_${s}`;
const pageId = (s: Space) => `pge_${s}`;

describe("migration 0049: what AI may do per space type", () => {
  it("reads every type as suggest and changes nobody's rights", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 4, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const apply = async (pick: (f: string) => boolean) => {
      for (const f of files.filter(pick)) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    };

    // The organisation before 0043, so 0043 gives it its types as it gave every organisation then; then up to 0046.
    await apply((f) => f < "0043");
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('${ORG}', 'reach.test', 'Northwind');
      INSERT INTO users (id, organisation_id, email, name, role, kind) VALUES
        ('${admin}', '${ORG}', 'admin@reach.test', 'Ada Admin', 'admin', 'person'),
        ('${person.id}', '${ORG}', 'mo@reach.test', 'Mo Member', 'member', 'person');
      INSERT INTO users (id, organisation_id, email, name, role, kind, owner_user_id) VALUES
        ('${agent.id}', '${ORG}', 'agent@agents.reach.test', 'Agent', 'member', 'agent', '${admin}');
    `);
    await apply((f) => f >= "0043" && f < "0047");
    await client.unsafe(`
      INSERT INTO spaces (id, organisation_id, kind, type_id, slug, name, visibility, owner_id, created_by, created_channel, ai_writes_directly, linked_record_id) VALUES
        ('${spaceId("fennec")}', '${ORG}', 'shared', (SELECT id FROM space_types WHERE organisation_id = '${ORG}' AND key = 'clients'), 'acme', 'Acme', 'org', NULL, NULL, 'fennec', false, 'cmp_acme'),
        ('${spaceId("agents")}', '${ORG}', 'shared', (SELECT id FROM space_types WHERE organisation_id = '${ORG}' AND key = 'clients'), 'globex', 'Globex', 'org', NULL, '${agent.id}', 'mcp', true, 'cmp_globex'),
        ('${spaceId("team_off")}', '${ORG}', 'shared', (SELECT id FROM space_types WHERE organisation_id = '${ORG}' AND key = 'team'), 'sales', 'Sales', 'org', NULL, '${admin}', 'editor', false, NULL),
        ('${spaceId("team_on")}', '${ORG}', 'shared', (SELECT id FROM space_types WHERE organisation_id = '${ORG}' AND key = 'team'), 'wiki', 'Wiki', 'org', NULL, '${admin}', 'editor', true, NULL),
        ('${spaceId("secret")}', '${ORG}', 'shared', (SELECT id FROM space_types WHERE organisation_id = '${ORG}' AND key = 'team'), 'board', 'Board', 'private', NULL, '${admin}', 'editor', true, NULL),
        ('${spaceId("personal")}', '${ORG}', 'personal', NULL, 'ada', 'Ada', 'private', '${admin}', NULL, 'editor', false, NULL);
      INSERT INTO space_members (organisation_id, space_id, user_id, space_right) VALUES
        ('${ORG}', '${spaceId("fennec")}', '${admin}', 'manage'),
        ('${ORG}', '${spaceId("agents")}', '${agent.id}', 'manage'), ('${ORG}', '${spaceId("agents")}', '${admin}', 'manage'),
        ('${ORG}', '${spaceId("team_off")}', '${admin}', 'manage'), ('${ORG}', '${spaceId("team_off")}', '${agent.id}', 'edit'), ('${ORG}', '${spaceId("team_off")}', '${person.id}', 'edit'),
        ('${ORG}', '${spaceId("team_on")}', '${admin}', 'manage'), ('${ORG}', '${spaceId("team_on")}', '${agent.id}', 'edit'),
        ('${ORG}', '${spaceId("secret")}', '${admin}', 'manage'),
        ('${ORG}', '${spaceId("personal")}', '${admin}', 'manage');
    `);
    for (const s of SPACES) {
      await client.unsafe(`
        INSERT INTO pages (id, organisation_id, space_id, parent_id, sort_key, kind, title) VALUES ('${pageId(s)}', '${ORG}', '${spaceId(s)}', NULL, 'a0', 'doc', 'Notes ${s}');
        INSERT INTO versions (id, organisation_id, page_id, number, markdown, author_ids, channel) VALUES ('ver_${s}', '${ORG}', '${pageId(s)}', 1, '# Notes', '{${admin}}', 'editor');
      `);
    }
    const before = await client`SELECT s.*, (SELECT array_agg(m.user_id || ':' || m.space_right ORDER BY m.user_id) FROM space_members m WHERE m.space_id = s.id) AS members FROM spaces s ORDER BY s.id`;

    // The upgrade: everything after 0046, 0049 among it.
    await apply((f) => f >= "0047");
    // Read before drizzle wraps the client, which reads timestamps as text from then on (and before 0052's new column,
    // the statement prepared for `before` was reused, which hid that).
    const after = await client`SELECT s.*, (SELECT array_agg(m.user_id || ':' || m.space_right ORDER BY m.user_id) FROM space_members m WHERE m.space_id = s.id) AS members FROM spaces s ORDER BY s.id`;
    const fresh = drizzle(client, { schema }) as unknown as Db;

    expect((await client`SELECT key, agents FROM space_types WHERE organisation_id = ${ORG} ORDER BY key`).map((t) => [t.key, t.agents])).toEqual([
      ["clients", null],
      ["team", null],
    ]);
    expect((await listSpaceTypes(fresh, ORG)).map((t) => [t.key, t.agents]).sort()).toEqual([["clients", "suggest"], ["team", "suggest"]]);
    // A later migration may add a column of its own, unset (0052's hybrid_search): every column there before is as it was.
    const columns = Object.keys(before[0]!);
    expect(after.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]])))).toEqual([...before]);
    for (const r of after) for (const [c, v] of Object.entries(r)) if (!columns.includes(c)) expect(v, c).toBeNull();
    // A type made from here on starts on write; the column holds nothing else.
    await client`INSERT INTO space_types (id, organisation_id, key, singular, plural, position, look) VALUES ('spt_new', ${ORG}, 'matters', 'Matter', 'Matters', 5, 'face')`;
    expect((await client`SELECT agents FROM space_types WHERE id = 'spt_new'`)[0]!.agents).toBe("write");
    await expect(client`UPDATE space_types SET agents = 'propose' WHERE id = 'spt_new'`).rejects.toThrow(/check/i);

    // What each can do, through the write path, exactly as before 0049.
    const right = async (actor: Actor, s: Space) => (await pageAccess(fresh, { organisationId: ORG, actor, pageId: pageId(s) }))?.right ?? null;
    const change = (actor: Actor, s: Space) =>
      writeOrPropose({ actor, organisationId: ORG, pageId: pageId(s), baseVersion: 1, markdown: "# Notes\n\nA change.", channel: "mcp", idempotencyKey: randomId(), mcpSessionId: "mcs_upgrade" }, fresh);
    const newPage = (actor: Actor, s: Space) =>
      createDocPage({ actor, viewer: { id: actor.id, organisationId: ORG, role: "member", kind: actor.kind }, spaceId: spaceId(s), parentId: null, title: `New in ${s}`, markdown: "# New", idempotencyKey: randomId(), mcpSessionId: "mcs_upgrade" }, fresh);
    const outcome = (r: { ok: boolean; reason?: string; outcome?: string }) => (r.ok ? r.outcome : r.reason);

    // The agent: Fennec's space it reads and may only suggest in; its own space and the switched-on wiki it saves in;
    // the team space it edits without the switch it suggests in; the private board and Ada's own it never sees.
    expect(await right(agent, "fennec")).toBe("read");
    expect(outcome(await change(agent, "fennec"))).toBe("proposed");
    expect(outcome(await newPage(agent, "fennec"))).toBe("forbidden");
    expect(await right(agent, "agents")).toBe("manage");
    expect(outcome(await change(agent, "agents"))).toBe("version");
    expect(outcome(await newPage(agent, "agents"))).toBe("version");
    expect(await right(agent, "team_off")).toBe("edit");
    expect(outcome(await change(agent, "team_off"))).toBe("proposed");
    expect(outcome(await newPage(agent, "team_off"))).toBe("proposals-only");
    expect(await right(agent, "team_on")).toBe("edit");
    expect(outcome(await change(agent, "team_on"))).toBe("version");
    expect(await right(agent, "secret")).toBeNull();
    expect(outcome(await change(agent, "secret"))).toBe("not-found");
    expect(await right(agent, "personal")).toBeNull();
    // A person's own Claude: the same rule, under the person's own rights.
    expect(outcome(await change(person, "team_off"))).toBe("proposed");
    expect(outcome(await change(person, "fennec"))).toBe("proposed");
    // What list_spaces reads: the agent's right per space, unchanged.
    const listed = await listSpaces(fresh, { id: agent.id, organisationId: ORG, role: "member", kind: "agent" });
    expect(Object.fromEntries(listed.map((s) => [s.id, s.right]))).toEqual({
      [spaceId("fennec")]: "read",
      [spaceId("agents")]: "manage",
      [spaceId("team_off")]: "edit",
      [spaceId("team_on")]: "edit",
    });
  });
});
