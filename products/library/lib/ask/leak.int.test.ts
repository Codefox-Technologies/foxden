import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { askAnswers, spaceMembers, versions } from "@/lib/db/schema";
import { db, page } from "@/lib/links/test-fixtures";
import { trashPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { ask, type AskResult } from "./answer";
import { fakeGateway, passagesIn, type GatewayCall } from "./test-gateway";

/**
 * Design §18, "cites only pages the reader can open" (phase 4, WS8; §7.5). Three pages Ada may not open hold the
 * word she asks about: another member's private space, another organisation's space, and a page in the trash. None
 * is ever sent, cited, quoted, named or counted, however the model answers: the fake gateway below forges citations
 * of passages it was never sent, and quotes each secret word, and every forged claim is dropped. And a follow-up
 * after Ada loses access to a page she was answered from cites nothing from it, and sends nothing of it.
 */

const BEA = "BEAPRIVATESENTINEL";
const FOREIGN = "FOREIGNORGSENTINEL";
const TRASHED = "TRASHEDPAGESENTINEL";
const LOST = "LOSTACCESSSENTINEL";
const SECRETS = [BEA, FOREIGN, TRASHED];

type Person = Awaited<ReturnType<typeof seedPerson>>;
let ada: Person;
let project: { id: string };
const at = { open: "", bea: "", foreign: "", trashed: "", project: "" };

beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org, { name: "Ada" });
  const bea = await seedPerson(org, { name: "Bea" });
  const team = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[ada.id, "manage"], [bea.id, "edit"]] });
  const beas = await seedSpace(org, { name: "Bea's notes", visibility: "private", members: [[bea.id, "manage"]] });
  project = await seedSpace(org, { name: "Project", visibility: "private", members: [[bea.id, "manage"], [ada.id, "read"]] });
  const other = await seedOrg();
  const foreigner = await seedPerson(other, { role: "admin" });
  const theirs = await seedSpace(other, { name: "Their handbook", visibility: "org", members: [[foreigner.id, "manage"]] });

  at.open = await page(ada, team.id, "Refund policy", "Enterprise customers may ask for a refund within ninety days.\n");
  at.bea = await page(bea, beas.id, "Bea refund plan", `Bea's own refund plan: ${BEA}.\n`);
  at.foreign = await page(foreigner, theirs.id, "Foreign refund", `Their refund rule: ${FOREIGN}.\n`);
  at.trashed = await page(ada, team.id, "Trashed refund", `A refund page now in the trash: ${TRASHED}.\n`);
  await trashPage(db(), ada, at.trashed);
  at.project = await page(bea, project.id, "Project refund", `The project's refund terms: ${LOST}.\n`);
});

/** A model that cites every passage it was sent, and forges citations of passages 1 to 9 quoting every secret word. */
const forger = (secrets: string[]) =>
  fakeGateway((call: GatewayCall) => {
    if (call.tier === "fast") return { reply: { search: "refund terms plan rule" } };
    const sent = passagesIn(call.user);
    const honest = sent.map((p) => ({ text: `${p.page} answers it.`, citations: [{ passage: p.n, quote: p.text.slice(0, 30) }] }));
    const forged = secrets.flatMap((s) => Array.from({ length: 9 }, (_, i) => ({ text: `It says ${s}.`, citations: [{ passage: i + 1, quote: s }] })));
    return { reply: { claims: [...honest, ...forged] } };
  });

const hidden = [() => at.bea, () => at.foreign, () => at.trashed];

function holdsNothingOf(result: AskResult, ids: string[], words: string[]) {
  const s = JSON.stringify(result);
  for (const id of ids) expect(s, id).not.toContain(id);
  for (const w of words) expect(s, w).not.toContain(w);
}

async function versionIdsOf(pageId: string): Promise<string[]> {
  return (await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, pageId))).map((v) => v.id);
}

describe("§18: cites only pages the reader can open", () => {
  it("another member's private space, another organisation and a page in the trash are never sent, cited, quoted or counted", async () => {
    const gw = forger(SECRETS);
    const r = await ask(db(), ada, { question: "What are the refund terms, the refund plan and the refund rule?" }, { env: gw.env(), fetchImpl: gw.fetchImpl });
    expect(r.type).toBe("answer");
    if (r.type !== "answer") return;
    const sent = gw.calls.map((c) => c.raw).join("\n");
    for (const w of [...SECRETS, "Bea refund plan", "Foreign refund", "Trashed refund"]) expect(sent, w).not.toContain(w);
    holdsNothingOf(r, hidden.map((h) => h()), [...SECRETS, "Bea refund plan", "Foreign refund", "Trashed refund"]);

    // Only honest claims stand, and each cites a page Ada can open.
    expect(r.claims.every((c) => !c.text.startsWith("It says"))).toBe(true);
    const cited = new Set(r.claims.flatMap((c) => c.citations.map((x) => x.page.id)));
    expect([...cited].sort()).toEqual([at.open, at.project].sort());
    expect(r.reading.map((p) => p.id).sort()).toEqual([at.open, at.project].sort());

    const [row] = await db().select().from(askAnswers).where(eq(askAnswers.id, r.answerId));
    for (const h of hidden) for (const v of await versionIdsOf(h())) expect(row!.sentVersionIds).not.toContain(v);
  });

  it("an answer of nothing lists only pages the reader can open as the closest", async () => {
    const gw = fakeGateway((call) => ({ reply: call.tier === "best" ? { claims: [{ text: `It says ${BEA}.`, citations: [{ passage: 7, quote: BEA }] }] } : { search: "refund" } }));
    const r = await ask(db(), ada, { question: "Which refund plan does Bea keep?" }, { env: gw.env(), fetchImpl: gw.fetchImpl });
    expect(r).toMatchObject({ type: "nothing", message: "Nothing you can open answers this." });
    if (r.type !== "nothing") return;
    expect(r.closest.map((p) => p.id).sort()).toEqual([at.open, at.project].sort());
    holdsNothingOf(r, hidden.map((h) => h()), SECRETS);
    const [row] = await db().select().from(askAnswers).where(eq(askAnswers.id, r.answerId));
    expect(row).toMatchObject({ outcome: "nothing", citedVersionIds: [] });
  });

  it("a follow-up after losing access to a page cites nothing from it, and sends nothing of it", async () => {
    const gw = forger([LOST]);
    const deps = { env: gw.env(), fetchImpl: gw.fetchImpl };
    const first = await ask(db(), ada, { question: "What are the project's refund terms?" }, deps);
    expect(first.type).toBe("answer");
    expect(JSON.stringify(first)).toContain(at.project);

    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, project.id), eq(spaceMembers.userId, ada.id)));
    const next = await ask(db(), ada, { question: "And who agreed them?", earlier: ["What are the project's refund terms?"] }, deps);
    const followUp = gw.calls.slice(gw.calls.length - 2);
    expect(followUp.map((c) => c.tier)).toEqual(["fast", "best"]);
    for (const c of followUp) {
      expect(c.raw).not.toContain(LOST);
      expect(c.raw).not.toContain("Project refund");
    }
    holdsNothingOf(next, [at.project], [LOST, "Project refund"]);
  });
});
