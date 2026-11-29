import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { askLimits } from "@/lib/config/env";
import { askAnswers, fileTexts, spaceMembers, spaces, versions } from "@/lib/db/schema";
import { blobStore } from "@/lib/files/store";
import { uploadFilePage } from "@/lib/files/upload";
import { db, page } from "@/lib/links/test-fixtures";
import { trashPage } from "@/lib/pages/write";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { purgeDocText } from "@/lib/write/purge";
import { ask } from "./answer";
import { answerRequest, buildContext, docText } from "./context";
import { retrieve } from "./retrieve";
import { defaultReply, fakeGateway, passagesIn, type GatewayCall } from "./test-gateway";

/**
 * Design §18, "never sends a flagged page to the model" (phase 4, WS8). A fake of Admin's gateway records every
 * payload, exactly as sent, and none of these is in any of them: a version flagged for a credential, a file not
 * scanned (not yet, or never), a space whose managers keep it out of Ask, a page lost between finding it and
 * building the payload (trashed, or its space closed to the asker), purged text, and an earlier answer on a
 * follow-up. The versions sent are exactly the log's, and every page sent is one the asker may open now.
 *
 * Every page holds "refund", so the search finds it; each one that must not be sent carries its own sentinel.
 */

const KEY = "AKIAIOSFODNN7EXAMPLE";
const QUIET = "QUIETSPACESENTINEL";
const LOST = "LOSTPAGESENTINEL";
const CLOSED = "CLOSEDSPACESENTINEL";
const PURGED = "PURGEDTEXTSENTINEL";
const ANSWER = "EARLIERANSWERSENTINEL";

type Person = Awaited<ReturnType<typeof seedPerson>>;
let ada: Person;
let team: { id: string; slug: string };
let board: { id: string; slug: string };
const at = { clean: "", flagged: "", quiet: "", pending: "", notScanned: "", lost: "", closed: "", purged: "" };
const limits = askLimits();

beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org, { role: "admin", name: "Ada" });
  team = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[ada.id, "manage"]] });
  const quiet = await seedSpace(org, { name: "Quiet", visibility: "org", members: [[ada.id, "manage"]] });
  board = await seedSpace(org, { name: "Board", visibility: "private", members: [[ada.id, "edit"]] });
  await db().update(spaces).set({ askReads: false }).where(eq(spaces.id, quiet.id));

  at.clean = await page(ada, team.id, "Refund policy", "# Refunds\n\nEnterprise customers may ask for a refund within ninety days.\n");
  at.flagged = await page(ada, team.id, "Refund keys", `The refund service signs with aws_key = ${KEY}\n`);
  at.quiet = await page(ada, quiet.id, "Refund exceptions", `Every refund exception: ${QUIET}.\n`);
  at.lost = await page(ada, team.id, "Old refund note", `A refund note: ${LOST}.\n`);
  at.closed = await page(ada, board.id, "Board refund minute", `The board on refund: ${CLOSED}.\n`);
  at.purged = await page(ada, team.id, "Refund desk", `The refund desk line, ${PURGED}, is open daily.\n`);

  const store = blobStore();
  const upload = async (fileName: string) => {
    const up = await uploadFilePage({ actor: { ...ada, kind: "person" }, spaceId: team.id, fileName, body: chunks(makePdf(["refund schedule"])) }, { store });
    if (!up.ok) throw new Error(up.message);
    return up.pageId;
  };
  // Not read yet: flagged from upload until the extractor clears it.
  at.pending = await upload("refund-pending.pdf");
  // Never readable: the extractor gave up, so it stays flagged.
  at.notScanned = await upload("refund-unreadable.pdf");
  const [v] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, at.notScanned));
  await db().insert(fileTexts).values({ organisationId: org.id, versionId: v!.id, status: "not-scanned", reason: "failed" });
});

const everything = (calls: GatewayCall[]) => calls.map((c) => c.raw).join("\n");

function neverSent(calls: GatewayCall[], ...sentinels: string[]) {
  const sent = everything(calls);
  for (const s of sentinels) expect(sent, s).not.toContain(s);
}

describe("§18: never sends a flagged page to the model", () => {
  it("sends the clean page it may read, and none of the flagged, unscanned or kept-out ones; names the flagged page, never reads it", async () => {
    const gw = fakeGateway();
    const r = await ask(db(), ada, { question: "What is our refund policy for enterprise customers?" }, { env: gw.env(), fetchImpl: gw.fetchImpl });
    expect(r.type).toBe("answer");
    if (r.type !== "answer") return;
    expect(gw.calls.map((c) => c.tier)).toEqual(["best"]);
    expect(gw.calls[0]!.externalUserId).toBe(ada.id);
    neverSent(gw.calls, KEY, QUIET, "Refund keys", "Refund exceptions", "refund-pending.pdf", "refund-unreadable.pdf");

    // The flagged page is named for the asker, who may open it; the unscanned files are not "flagged", only not read.
    expect(r.flagged.map((p) => p.id)).toEqual([at.flagged]);
    const sent = passagesIn(gw.calls[0]!.user);
    expect(sent.map((p) => p.page)).toContain("Refund policy");
    for (const id of [at.flagged, at.quiet, at.pending, at.notScanned]) expect(r.reading.map((p) => p.id)).not.toContain(id);

    // The versions sent are exactly the log's, each one's text is in the payload, and the cited ones are among them.
    const [row] = await db().select().from(askAnswers).where(eq(askAnswers.id, r.answerId));
    expect(row).toMatchObject({ outcome: "answered", askerId: ada.id, followUp: false, tiers: ["best"], outputTokens: expect.any(Number) });
    const latest = await Promise.all(
      r.reading.map(async (p) => (await db().select({ id: versions.id, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, p.id)).orderBy(versions.number)).at(-1)!),
    );
    expect([...row!.sentVersionIds].sort()).toEqual(latest.map((v) => v.id).sort());
    expect(sent).toHaveLength(row!.sentVersionIds.length);
    for (const v of latest) expect(gw.calls[0]!.user).toContain(docText(v.markdown!).split("\n").at(-1)!);
    for (const id of row!.citedVersionIds) expect(row!.sentVersionIds).toContain(id);
    expect(row!.citedVersionIds.length).toBeGreaterThan(0);
  });

  it("asked in a space Ask may not read, refuses before anything is read or sent", async () => {
    const gw = fakeGateway();
    const [quiet] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, ada.organisationId), eq(spaces.name, "Quiet")));
    const r = await ask(db(), ada, { question: "Which refund exceptions are there?", spaceId: quiet!.id }, { env: gw.env(), fetchImpl: gw.fetchImpl });
    expect(r).toMatchObject({ type: "refused", reason: "space-off", message: "This space is not read by Ask." });
    expect(gw.calls).toEqual([]);
  });

  it("rereads as the asker when it builds: a page trashed, a space closed to them, purged text and a space kept out meanwhile are not sent", async () => {
    const found = await retrieve(db(), ada, "refund note board desk", { spaceId: null }, limits);
    for (const id of [at.lost, at.closed, at.purged, at.clean]) expect(found.pages.map((p) => p.id)).toContain(id);

    // Between finding and building: the note is trashed, Ada leaves the board, the desk line is purged.
    await trashPage(db(), ada, at.lost);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, board.id), eq(spaceMembers.userId, ada.id)));
    expect(await purgeDocText({ actorId: ada.id, organisationId: ada.organisationId, pageId: at.purged, text: PURGED, versions: [2], reason: "a test of Ask" })).toMatchObject({ ok: true });

    const ctx = await buildContext(db(), ada, found, "refund note board desk", { spaceId: null }, limits);
    const ids = ctx.passages.map((p) => p.page.id);
    expect(ids).not.toContain(at.lost);
    expect(ids).not.toContain(at.closed);
    expect(ids).toContain(at.purged);
    const payload = answerRequest("Where is the refund desk?", [], ctx.passages);
    for (const s of [LOST, CLOSED, PURGED, "Board refund minute", "Old refund note"]) expect(JSON.stringify(payload), s).not.toContain(s);
    expect(payload.user).toContain("[removed]");

    // And a space its managers keep out of Ask after the finding.
    await db().update(spaces).set({ askReads: false }).where(eq(spaces.id, team.id));
    try {
      expect((await buildContext(db(), ada, found, "refund", { spaceId: null }, limits)).passages).toEqual([]);
    } finally {
      await db().update(spaces).set({ askReads: true }).where(eq(spaces.id, team.id));
    }
  });

  it("a follow-up sends the earlier questions and never an earlier answer, and its context is built again", async () => {
    const gw = fakeGateway((call) => {
      const reply = defaultReply(call) as { claims?: Array<{ text: string }> };
      if (call.tier === "best") for (const c of reply.claims ?? []) c.text = `${ANSWER} ${c.text}`;
      return { reply };
    });
    const deps = { env: gw.env(), fetchImpl: gw.fetchImpl };
    const first = await ask(db(), ada, { question: "What is our refund policy?" }, deps);
    expect(first.type).toBe("answer");
    expect(JSON.stringify(first)).toContain(ANSWER);

    const next = await ask(db(), ada, { question: "And for enterprise customers?", earlier: ["What is our refund policy?"] }, deps);
    expect(next.type).toBe("answer");
    const followUp = gw.calls.slice(1);
    expect(followUp.map((c) => c.tier)).toEqual(["fast", "best"]);
    expect(followUp[0]!.user).toContain("What is our refund policy?");
    neverSent(followUp, ANSWER, KEY, QUIET);
    // The answer's own words reached nothing but the asker's panel.
    expect(passagesIn(followUp[1]!.user).length).toBeGreaterThan(0);
    const [row] = await db().select().from(askAnswers).where(eq(askAnswers.id, (next as { answerId: string }).answerId));
    expect(row).toMatchObject({ followUp: true, tiers: ["fast", "best"] });
  });
});
