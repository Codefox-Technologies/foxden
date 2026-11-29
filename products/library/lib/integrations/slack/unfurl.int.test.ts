/**
 * Link cards in Slack against the database: `findPages` reads each page with its space and its newest version, the
 * rule keeps only the company-wide ones, and a card sent is recorded in the audit by id alone.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages, spaces, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { isCompanyWide } from "./card";
import { findPages, recordUnfurls, sendUnfurls } from "./unfurl";

const db = () => getDb();
const BASE = "https://library.example.com";

async function world() {
  const org = await seedOrg();
  const person = await seedPerson(org);
  const team = await seedSpace(org, { visibility: "org", name: "Handbook", members: [[person.id, "manage"]] });
  const admins = await seedSpace(org, { visibility: "admins", members: [[person.id, "manage"]] });
  const closed = await seedSpace(org, { visibility: "private", members: [[person.id, "manage"]] });
  const shelved = await seedSpace(org, { visibility: "org", members: [[person.id, "manage"]] });
  await db().update(spaces).set({ archivedAt: new Date() }).where(eq(spaces.id, shelved.id));
  const open = await seedPage(org, team.id, { title: "Holiday rota", authorId: person.id, markdown: "# Rota\n\nFirst draft." });
  await db().insert(versions).values({ id: newId("ver"), organisationId: org.id, pageId: open.id, number: 2, markdown: "# Rota\n\nWho is away, and who covers.", authorIds: [person.id], channel: "editor" });
  const confidential = await seedPage(org, team.id, { title: "Salaries", authorId: person.id });
  await db().update(pages).set({ confidential: true }).where(eq(pages.id, confidential.id));
  const trashed = await seedPage(org, team.id, { title: "Old", authorId: person.id });
  await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, trashed.id));
  const restricted = await seedPage(org, admins.id, { title: "Board", authorId: person.id });
  const hidden = await seedPage(org, closed.id, { title: "Mine", authorId: person.id });
  const archived = await seedPage(org, shelved.id, { title: "Shelved", authorId: person.id });
  return { org, open, confidential, trashed, restricted, hidden, archived };
}

describe("findPages and the rule", () => {
  it("reads each page with its space and newest version, and keeps only the company-wide one", async () => {
    const w = await world();
    const ids = [w.open.id, w.confidential.id, w.trashed.id, w.restricted.id, w.hidden.id, w.archived.id, "pge_nothere"];
    const rows = await findPages(db(), ids);
    expect(rows.map((r) => r.id).sort()).toEqual(ids.slice(0, 6).sort());
    const open = rows.find((r) => r.id === w.open.id)!;
    expect(open).toMatchObject({ title: "Holiday rota", kind: "doc", spaceName: "Handbook", organisationId: w.org.id });
    expect(open.latest?.markdown).toContain("Who is away");
    expect(rows.filter(isCompanyWide).map((r) => r.id)).toEqual([w.open.id]);
  });

  it("sends a card for the company-wide page only, and records it by id with nothing else", async () => {
    const w = await world();
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ ok: true })));
    const links = [w.open, w.restricted, w.hidden].map((p) => ({ url: `${BASE}/p/${p.id}`, pageId: p.id }));
    const result = await sendUnfurls(
      { eventId: "Ev1", channel: "C1", ts: "1.2", unfurlId: null, source: null, links, at: new Date().toISOString() },
      { config: { token: "xoxb-t", signingSecret: "s", baseUrl: BASE }, fetch, findPages: (ids) => findPages(db(), ids), describe: async () => null, record: (rows) => recordUnfurls(db(), rows) },
    );
    expect(result).toBe("sent");
    const unfurls = JSON.parse(new URLSearchParams(String(fetch.mock.calls[0]![1]!.body)).get("unfurls")!);
    expect(Object.keys(unfurls)).toEqual([`${BASE}/p/${w.open.id}`]);
    const rows = await db().select().from(audit).where(and(eq(audit.organisationId, w.org.id), eq(audit.action, "page.unfurled")));
    expect(rows.map((r) => ({ subjectKind: r.subjectKind, subjectId: r.subjectId, actorId: r.actorId, detail: r.detail, reason: r.reason }))).toEqual([
      { subjectKind: "page", subjectId: w.open.id, actorId: null, detail: {}, reason: null },
    ]);
  });
});
