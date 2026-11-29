/**
 * Reading an install's configuration straight from its tables, keyed as a setup file keys it, and the differences
 * between two. It does not use the exporter, so a part the
 * exporter forgot shows here as a difference rather than passing unseen. `scripts/setup-compare.ts` is the command
 * line over two databases; `setup.int.test.ts` compares two organisations in one.
 *
 * Read only. Compared as what each setting does (a space type made before 0049 reads as `suggest`, as `typeOf`
 * reads it; a type's starting template only while it is a live organisation template, as `startingTemplateOf`
 * reads it; Ask with no row is on; hybrid search with no row is its default, and a space's with none is on; a
 * product's links with no row are off; a part of the brain with no row follows
 * the organisation's `brain_on_by_default`, off for one from before 0064). What is never configuration is not
 * compared and is counted beside it: people and members, pages other than templates, a mirror's credential and its
 * readers' choice, a space's uploaded logo, the brain's agent and its runs, what Arctic last said it holds
 * (`brain_org_settings.arctic_calls`), row ids and times. Call notes' space for calls with no company is compared by
 * its slug.
 */
import { createHash } from "node:crypto";
import type postgres from "postgres";
import { BRAIN_CAPABILITIES } from "@/lib/db/schema/brain";

type Sql = ReturnType<typeof postgres>;
type Rows = Map<string, Record<string, unknown>>;

const sha = (s: string | null) => (s === null ? null : createHash("sha256").update(s).digest("hex").slice(0, 16));

export async function configuration(sql: Sql, domain: string | undefined): Promise<{ org: string; parts: Record<string, Rows>; notes: Record<string, unknown> }> {
  const orgs = domain ? await sql`SELECT id FROM organisations WHERE domain = ${domain}` : await sql`SELECT id FROM organisations`;
  if (orgs.length !== 1) throw new Error(`Expected one organisation${domain ? ` for ${domain}` : ""}, found ${orgs.length}: pass --domain.`);
  const org = orgs[0]!.id as string;
  const keyed = (rows: Array<Record<string, unknown>>, key: (r: Record<string, unknown>) => string): Rows => new Map(rows.map((r) => [key(r), r]));

  // A type's method (0062, 0077): its staleness as set (null is unset, 180), and its starting template and its
  // instructions for agents as they act, each a live organisation template named by its space and key (else title), as
  // the templates part names it; a gone one is none. What a write does with the pages it names (0079) as it acts.
  const types = await sql`
    SELECT t.key, t.singular, t.plural, t.position, t.rail_cap, t.go_letters, t.look, t.icon, t.emoji, t.link_app, t.link_record_type, t.holds_rooms,
           t.outside_sharing, t.for_one_party, t.default_visibility, t.graph_slot, t.columns, t.legacy_kind, coalesce(t.agents, 'suggest') AS agents,
           t.stale_after_days, coalesce(t.link_mentions, 'suggest') AS link_mentions,
           (SELECT s.slug || '/' || coalesce(p.key, p.title) FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.id = t.starting_template_id AND p.template_scope = 'organisation' AND p.trashed_at IS NULL) AS starting_template,
           (SELECT s.slug || '/' || coalesce(p.key, p.title) FROM pages p JOIN spaces s ON s.id = p.space_id
             WHERE p.id = t.instructions_template_id AND p.template_scope = 'organisation' AND p.trashed_at IS NULL) AS instructions
    FROM space_types t WHERE t.organisation_id = ${org}`;
  // A mirror's paths in byte order (COLLATE "C"), so two installs whose databases sort text differently (the suite's
  // musl image and a glibc one) read the same paths alike.
  const spaceRows = await sql`
    SELECT s.slug, s.name, s.kind, t.key AS type, s.visibility, s.linked_record_id, s.icon, s.emoji, s.hue, s.graph_colour, s.upload_quota_mb,
           s.allow_outside_sharing, s.comments_from, s.suggestions_from, s.review_asks, s.offer_organisation_templates, s.ask_reads,
           s.ai_writes_directly, s.suite_app, (rs.space_id IS NOT NULL) AS rooms_may_show, coalesce(s.hybrid_search, true) AS hybrid_search,
           m.repository, m.branch, (SELECT array_agg(p ORDER BY p COLLATE "C") FROM unnest(m.paths) p) AS paths
    FROM spaces s
    LEFT JOIN space_types t ON t.id = s.type_id
    LEFT JOIN room_sources rs ON rs.space_id = s.id AND rs.organisation_id = s.organisation_id
    LEFT JOIN mirrors m ON m.space_id = s.id
    WHERE s.organisation_id = ${org} AND s.kind IN ('shared', 'mirrored')`;
  // A template, by its space and title, with the text of each live page in it (latest version), in tree order.
  const templates = await sql`
    WITH RECURSIVE tree AS (
      SELECT p.id, p.id AS root, p.title::text AS path FROM pages p
      WHERE p.organisation_id = ${org} AND p.template_scope IS NOT NULL AND p.trashed_at IS NULL
      UNION ALL
      SELECT c.id, tree.root, tree.path || ' / ' || c.title FROM pages c JOIN tree ON c.parent_id = tree.id WHERE c.trashed_at IS NULL
    )
    SELECT s.slug AS space, r.title, r.template_scope AS scope, r.key,
           (SELECT string_agg(tree.path || ': ' || coalesce((SELECT v.markdown FROM versions v WHERE v.page_id = tree.id ORDER BY v.number DESC LIMIT 1), ''), E'\n' ORDER BY tree.path)
            FROM tree WHERE tree.root = r.id) AS content
    FROM pages r JOIN spaces s ON s.id = r.space_id
    WHERE r.organisation_id = ${org} AND r.template_scope IS NOT NULL AND r.trashed_at IS NULL`;
  const presets = await sql`
    SELECT rp.kind, rp.name, rp.description, rp.verify_every_visit, rp.downloads, rp.watermark, rp.print, rp.expiry_days, rp.retention_days,
           rp.hidden_at IS NOT NULL AS hidden, coalesce(rp.is_default, false) AS usual,
           s.slug AS terms_space, p.title AS terms_title
    FROM room_presets rp LEFT JOIN pages p ON p.id = rp.terms_page_id LEFT JOIN spaces s ON s.id = p.space_id
    WHERE rp.organisation_id = ${org}`;
  const brand = await sql`SELECT name, accent, paper, logo_sha256 FROM brands WHERE organisation_id = ${org}`;
  const ask = await sql`SELECT coalesce((SELECT ask_on FROM ask_settings WHERE organisation_id = ${org}), true) AS on`;
  // Hybrid search as it acts: an admin's switch, else `HYBRID_DEFAULT` (lib/search/hybrid-settings.ts), on for an
  // organisation made after 0052 ran and off for one from before it.
  const search = await sql`
    SELECT coalesce(ss.hybrid_on, o.created_at >= coalesce((SELECT applied_at FROM schema_migrations WHERE name = '0052_hybrid_search.sql'), '-infinity'::timestamptz)) AS hybrid
    FROM organisations o LEFT JOIN search_settings ss ON ss.organisation_id = o.id WHERE o.id = ${org}`;
  const notices = await sql`SELECT digest_hour, time_zone, waiting_every, waiting_overdue_days FROM notice_defaults WHERE organisation_id = ${org}`;
  const topics = await sql`SELECT topic, inbox, email_when FROM notice_default_choices WHERE organisation_id = ${org}`;
  const links = await sql`
    SELECT app, coalesce((SELECT links_on FROM suite_settings s WHERE s.organisation_id = ${org} AND s.app = a.app), false) AS on
    FROM (VALUES ('fennec'), ('recall'), ('corsac')) AS a(app)`;
  const fennec = await sql`SELECT u.email AS default_manager FROM fennec_settings f JOIN users u ON u.id = f.default_manager_id WHERE f.organisation_id = ${org}`;
  // Each part of the brain as it acts: its own switch, else the organisation's default; a null cap is the part's own.
  const brain = await sql`
    SELECT c.capability, coalesce(b.enabled, o.brain_on_by_default IS TRUE) AS on, b.run_cap, coalesce(b.options, '{}'::jsonb) AS options
    FROM organisations o
    CROSS JOIN unnest(${sql.array([...BRAIN_CAPABILITIES])}::text[]) AS c(capability)
    LEFT JOIN brain_settings b ON b.organisation_id = o.id AND b.capability = c.capability
    WHERE o.id = ${org}`;
  const brainSpaces = await sql`
    SELECT s.slug, b.capability, b.enabled FROM brain_space_settings b JOIN spaces s ON s.id = b.space_id
    WHERE b.organisation_id = ${org} AND s.kind IN ('shared', 'mirrored')`;
  // Call notes' space for calls with no company (H3) by its slug, as the file names it: ids differ between installs.
  const slugOfSpace = new Map((await sql`SELECT id, slug FROM spaces WHERE organisation_id = ${org}`).map((r) => [r.id as string, r.slug as string]));
  for (const row of brain) {
    const options = row.options as Record<string, unknown>;
    if (row.capability !== "listen" || !("unmatchedSpaceId" in options)) continue;
    const { unmatchedSpaceId, ...rest } = options;
    row.options = { ...rest, unmatchedSpace: unmatchedSpaceId === null ? null : (slugOfSpace.get(String(unmatchedSpaceId)) ?? `missing:${String(unmatchedSpaceId)}`) };
  }

  const [counts] = await sql`
    SELECT (SELECT count(*)::int FROM users WHERE organisation_id = ${org}) AS people,
           (SELECT count(*)::int FROM pages WHERE organisation_id = ${org} AND template_scope IS NULL) AS pages,
           (SELECT count(*)::int FROM spaces WHERE organisation_id = ${org} AND kind = 'personal') AS personal_spaces,
           (SELECT count(*)::int FROM mirrors WHERE organisation_id = ${org} AND credential IS NOT NULL) AS mirror_credentials,
           (SELECT count(*)::int FROM space_logos WHERE organisation_id = ${org} AND source = 'upload') AS uploaded_logos,
           (SELECT count(*)::int FROM brain_runs WHERE organisation_id = ${org}) AS brain_runs`;
  return {
    org,
    parts: {
      spaceTypes: keyed(types, (r) => String(r.key)),
      spaces: keyed(spaceRows, (r) => String(r.slug)),
      templates: keyed(
        templates.map((t) => ({ ...t, content: sha(t.content as string | null) })),
        (r) => `${r.space}/${r.key ?? r.title}`,
      ),
      roomPresets: keyed(presets, (r) => String(r.kind)),
      brand: keyed(brand, () => "brand"),
      ask: keyed(ask, () => "ask"),
      search: keyed(search, () => "search"),
      notices: keyed(notices, () => "notices"),
      noticeTopics: keyed(topics, (r) => String(r.topic)),
      suiteLinks: keyed(links, (r) => String(r.app)),
      fennec: keyed(fennec, () => "fennec"),
      brain: keyed(brain, (r) => String(r.capability)),
      brainSpaces: keyed(brainSpaces, (r) => `${r.slug}/${r.capability}`),
    },
    notes: counts!,
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type Configuration = Awaited<ReturnType<typeof configuration>>;

/** What a snapshot says it is: one install's configuration as `configuration` read it, kept as JSON. */
export const SNAPSHOT_FORMAT = "library-configuration";

/**
 * A configuration as JSON, to compare later or on another box (`scripts/setup-compare.ts --snapshot`): an install whose
 * database is not reachable from the one being compared, production among them, is read where it runs and the file
 * carried. It holds what the compare reads and nothing else.
 */
export function snapshotOf(c: Configuration, takenAt = new Date()) {
  return {
    format: SNAPSHOT_FORMAT,
    takenAt: takenAt.toISOString(),
    org: c.org,
    parts: Object.fromEntries(Object.entries(c.parts).map(([part, rows]) => [part, Object.fromEntries(rows)])),
    notes: c.notes,
  };
}

/** A snapshot read back as a configuration; anything else is refused, saying what it is not. */
export function fromSnapshot(input: unknown): Configuration {
  const s = input as Partial<ReturnType<typeof snapshotOf>> | null;
  if (!s || s.format !== SNAPSHOT_FORMAT || typeof s.parts !== "object" || !s.parts) throw new Error(`That is not a configuration snapshot (format "${SNAPSHOT_FORMAT}").`);
  return {
    org: String(s.org),
    parts: Object.fromEntries(Object.entries(s.parts).map(([part, rows]) => [part, new Map(Object.entries(rows))])),
    notes: s.notes ?? {},
  };
}

/** Per part: how many rows each install has, and a line for each key or field that differs. */
export function differences(a: Configuration, b: Configuration): Array<{ part: string; inA: number; inB: number; lines: string[] }> {
  return [...new Set([...Object.keys(a.parts), ...Object.keys(b.parts)])].map((part) => {
    // A part one side does not read (a snapshot taken by an older Library) has no rows there, so each row of it shows.
    const [ra, rb] = [a.parts[part] ?? new Map(), b.parts[part] ?? new Map()];
    const lines: string[] = [];
    for (const key of [...new Set([...ra.keys(), ...rb.keys()])].sort()) {
      const [x, y] = [ra.get(key), rb.get(key)];
      if (!x || !y) {
        lines.push(`  ${key}: only in ${x ? "a" : "b"}`);
        continue;
      }
      for (const field of Object.keys(x)) if (!same(x[field], y[field])) lines.push(`  ${key}.${field}: a ${JSON.stringify(x[field])}, b ${JSON.stringify(y[field])}`);
    }
    return { part, inA: ra.size, inB: rb.size, lines };
  });
}
