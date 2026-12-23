import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answers } from "@codefox/shared/suite/door.ts";
import { companyRead } from "@codefox/shared/suite/fennec-sechura-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import type { Actor } from "@/lib/access/actor";
import { archiveRecord, createRecord } from "@/lib/core/records/commands";
import { purgeRecord } from "@/lib/core/records/purge";
import type { Id } from "@/lib/core/types";
import { rows } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { rworld } from "@/lib/access/rules/test-world";
import { resetDb } from "@/lib/test/db";
import { addMember, makeBoard, makeClientAccount, makePrincipal, makeType, read, run, seedWorkspace, type Seed } from "@/lib/test/factories";

const linked = vi.hoisted(() => {
  process.env.CORSAC_API_KEY = "csk_sechura-test-0123456789abcdef0123456789";
  process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
  process.env.SECHURA_FENNEC_SECRET = "fennec-sechura-secret-0123456789abcdef01";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  return { on: true };
});
vi.mock("./corsac", async (real) => {
  const actual = await real<typeof import("./corsac")>();
  return { ...actual, corsacConnection: () => (linked.on ? actual.corsacConnection() : null) };
});
const { cancelSignature, listSignatures, sendForSignature, signatureForm, signatureTemplates, signedCopy, signersOf, syncSignatures } = await import("./requests");

const AT = "2026-12-23T10:00:00.000Z";
let priceLabel = "Price";
const template = (id: string, title: string, testMode = false) => ({
  id, kind: "template", title, status: "draft", testMode, createdAt: AT, sentAt: null, completedAt: null, voidedAt: null, declinedAt: null,
  recipients: [{ id: "rcp_1", name: "Client", email: "client@placeholder.test", role: "signer", roleName: "Client", completedAt: null, declinedAt: null }, { id: "rcp_2", name: "Copy", email: "copy@placeholder.test", role: "cc", roleName: "Accounts", completedAt: null, declinedAt: null }],
  fields: [
    { id: "fld_price", recipientId: "rcp_1", type: "text", page: 1, label: priceLabel, readOnly: false, required: false, value: null },
    { id: "fld_scope", recipientId: "rcp_1", type: "text", page: 1, label: "Scope of work", readOnly: false, required: true, value: null },
    { id: "fld_sign", recipientId: "rcp_1", type: "signature", page: 1, label: "Signature", readOnly: false, required: true, value: null },
  ],
});
type Doc = Omit<ReturnType<typeof template>, "status"> & { status: string };
let docs: Map<string, Doc>;
let calls: Array<{ call: string; body: Record<string, unknown> | null; key: string | null }>;
/** What Corsac does instead of answering a call, by the call's name: refuse it, or do it and lose the answer. */
let trouble: Record<string, "refuse" | "lost" | "down">;

/** Fennec, for the client's people: `null` is one that is down. */
let asked: Array<Record<string, unknown>>;
let company: Record<string, unknown> | null;
const fennec = standInDoor("fennec", "fennec-sechura-secret-0123456789abcdef01", [
  answers(companyRead, (ask) => (asked.push(ask), (company ?? new Response("down", { status: 502 })) as never)),
]);

function corsac() {
  docs = new Map(); calls = []; trouble = {};
  const seen = new Map<string, unknown>();
  asked = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    if (new URL(String(url)).origin === "https://crm.test.invalid") return fennec(url, init);
    const { pathname } = new URL(String(url));
    const [, kind, id, action] = /^\/api\/v1\/(templates|documents)(?:\/([^/]+))?(?:\/(\w+))?$/.exec(pathname)!;
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${process.env.CORSAC_API_KEY}`);
    const call = action === "documents" ? "make" : action ?? (init.method === "DELETE" ? "delete" : kind === "templates" ? (id ? "template" : "templates") : "read");
    const key = headers.get("idempotency-key");
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ call, body, key });
    if (trouble[call] === "refuse") return Response.json({ title: "Unprocessable", detail: "The template has no signature box." }, { status: 422 });
    if (trouble[call] === "down") throw new TypeError("down");
    if (call === "download") return docs.get(id!)?.status === "completed" ? new Response("%PDF-signed", { headers: { "content-type": "application/pdf" } }) : Response.json({ title: "Conflict" }, { status: 409 });
    const answer = (() => {
      if (key && seen.has(key)) return seen.get(key);
      if (kind === "templates" && !id) return { data: [template("tpl_order", "Work order"), template("tpl_practice", "Practice", true)], nextCursor: null };
      if (kind === "templates" && !action) return id === "tpl_gone" ? null : template(id!, id === "tpl_practice" ? "Practice" : "Work order", id === "tpl_practice");
      if (call === "make") {
        const people = body!.bindings as Array<{ name: string; email: string }>;
        const doc: Doc = { ...template(`doc_${docs.size + 1}`, String(body!.title)), kind: "document", recipients: template("", "").recipients.map((r, i) => ({ ...r, ...people[i]!, roleName: null as never })) };
        docs.set(doc.id, doc);
        return { ...doc };
      }
      const doc = docs.get(id!);
      if (!doc) return null;
      if (call === "send") doc.status = "pending";
      if (call === "void") { if (doc.status !== "pending") return 409; doc.status = "voided"; }
      if (call === "delete") docs.delete(id!);
      return { ...doc };
    })();
    if (answer === null) return Response.json({ title: "Not found" }, { status: 404 });
    if (answer === 409) return Response.json({ title: "Conflict" }, { status: 409 });
    if (key) seen.set(key, answer);
    if (trouble[call] === "lost") throw new TypeError("reset");
    return Response.json(answer);
  });
}
const made = (call: string) => calls.filter((c) => c.call === call).length;

let seed: Seed;
let mo: Actor, looker: Actor, guest: Actor, agent: Actor;
let job: Id;
const PEOPLE = [{ role: "Client", name: "Hana Sato", email: "Hana@Brennow.example" }, { role: "Accounts", name: "Accounts", email: "accounts@brennow.example" }];
const input = (over: Record<string, unknown> = {}) => ({ id: newId(), template: "tpl_order", title: "Work order: Boiler", people: PEOPLE, boxes: { fld_price: "£1,250.00", fld_scope: "Fit the boiler" }, ...over });
const list = async (as: Actor = mo, id = job) => read((tx) => listSignatures(tx, as, id));
const state = async () => (await list())!.requests.map((r) => r.status);
const notices = () => read((tx) => rows<{ recipient_id: Id; message: string }>(tx, sql`SELECT recipient_id, message FROM notification WHERE effect_id LIKE 'signature:%' ORDER BY id`));
/** The worker leaves a send still under way alone for two minutes. */
const later = () => run(seed.admin, ({ tx }) => tx.execute(sql`UPDATE record_signature SET created_at = created_at - interval '10 minutes'`));

beforeEach(async () => {
  linked.on = true;
  corsac();
  await resetDb();
  seed = await seedWorkspace();
  mo = await makePrincipal(seed, { name: "Mo" });
  looker = await makePrincipal(seed, { name: "Vi" });
  guest = await makePrincipal(seed, { kind: "guest", name: "Guest" });
  agent = { ...(await makePrincipal(seed, { kind: "agent", name: "Bot" })), channel: "agent" };
  const type = await makeType(seed, "job", "JOB", [{ key: "price", name: "Price", type: "currency", options: { currency: "GBP" } }, { key: "contact", name: "Contact", type: "email" }]);
  const board = await makeBoard(seed, type.id, "jobs", { editPreset: "view_comment" });
  for (const who of [mo, guest, agent]) await addMember(seed, board.id, who);
  job = (await run(seed.admin, (ctx) => createRecord(ctx, { board: "jobs", title: "Boiler", values: { price: 125000, contact: "hana@brennow.example" } }))).id;
});
afterEach(() => vi.unstubAllGlobals());

describe("choosing a template", () => {
  it("offers what the company shares, without practice ones, and fills it from the record", async () => {
    expect(await signatureTemplates(mo, job)).toEqual([{ id: "tpl_order", title: "Work order" }]);
    expect(await signatureForm(mo, job, "tpl_order")).toEqual({
      title: "Work order: Boiler",
      roles: [{ name: "Client", signs: true, email: "hana@brennow.example" }, { name: "Accounts", signs: false, email: "" }],
      boxes: [{ id: "fld_price", label: "Price", value: "£1,250.00", locked: true }, { id: "fld_scope", label: "Scope of work", value: "", locked: false }],
    });
    await expect(signatureForm(mo, job, "tpl_gone")).rejects.toMatchObject({ code: "validation" });
    await expect(signatureForm(mo, job, "../me")).rejects.toMatchObject({ code: "validation" });
  });
});

it("a box named like a field this person cannot see, or a sum of one, stays empty", async () => {
  await resetDb();
  const w = await rworld();
  const said = async (as: Actor, label: string) => { priceLabel = label; return (await signatureForm(as, w.j1.id, "tpl_order")).boxes[0]!.value; };
  try {
    expect([await said(w.seed.admin, "Rate"), await said(w.seed.admin, "Total")].every(Boolean)).toBe(true);
    expect([await said(w.mo, "Rate"), await said(w.mo, "Total")]).toEqual(["", ""]);
  } finally { priceLabel = "Price"; }
});

describe("a press of Send", () => {
  it("makes one document, sends it once, and the record shows it is out", async () => {
    const press = input();
    expect(await sendForSignature(mo, job, press)).toEqual({ status: "sent", emailed: true });
    expect(await sendForSignature(mo, job, press)).toEqual({ status: "sent", emailed: null });
    expect([made("make"), made("send"), docs.size]).toEqual([1, 1, 1]);
    expect(calls.find((c) => c.call === "make")).toMatchObject({
      key: `sechura-sign-${press.id}`,
      body: {
        title: "Work order: Boiler", source: { app: "sechura", kind: "record", id: job },
        bindings: [{ roleName: "Client", name: "Hana Sato", email: "hana@brennow.example" }, { roleName: "Accounts", name: "Accounts", email: "accounts@brennow.example" }],
        // What the template requires stays open to the signer in Corsac; the rest is locked.
        prefill: { fld_price: { value: "£1,250.00", readOnly: true }, fld_scope: { value: "Fit the boiler", readOnly: false } },
      },
    });
    const { canSend, requests } = (await list())!;
    expect(canSend).toBe(true);
    expect(requests).toMatchObject([{ title: "Work order: Boiler", status: "sent", sentByName: "Mo", href: "https://sign.test.invalid/documents/doc_1", people: [{ name: "Hana Sato", signs: true, signed: false }, { name: "Accounts", signs: false }] }]);
    expect(JSON.stringify(requests)).not.toContain("@");
  });

  it("is refused to anyone who may not change the record, and Corsac hears nothing", async () => {
    for (const [who, code] of [[looker, "forbidden"], [guest, "forbidden"], [agent, "forbidden"]] as const) {
      await expect(sendForSignature(who, job, input())).rejects.toMatchObject({ code });
      await expect(signatureTemplates(who, job)).rejects.toMatchObject({ code });
    }
    const secret = await makeBoard(seed, (await makeType(seed, "deal", "DL")).id, "secret", { owner: seed.admin, visibility: "private" });
    const hidden = (await run(seed.admin, (ctx) => createRecord(ctx, { board: secret.key, title: "Secret", values: {} }))).id;
    await expect(sendForSignature(mo, hidden, input())).rejects.toMatchObject({ code: "not_found" });
    await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: job }));
    await expect(sendForSignature(mo, job, input())).rejects.toMatchObject({ code: "validation" });
    expect(calls).toEqual([]);
    // Someone who only looks sees where it stands; a guest is shown nothing of it.
    expect(await list(looker)).toEqual({ canSend: false, canCancel: false, requests: [] });
    expect(await list(guest)).toBeNull();
  });

  it("is refused for what a document cannot be made from, and leaves nothing", async () => {
    for (const bad of [{ people: [PEOPLE[0]!] }, { people: [{ ...PEOPLE[0]!, email: "not an address" }, PEOPLE[1]!] }, { boxes: { fld_sign: "x" } }, { template: "tpl_practice" }, { title: " " }, { id: "1" }])
      await expect(sendForSignature(mo, job, input(bad))).rejects.toMatchObject({ code: "validation" });
    trouble = { make: "refuse" };
    await expect(sendForSignature(mo, job, input())).rejects.toThrow(/could not send it: The template has no signature box\. Nothing was sent\./);
    trouble = { make: "down" };
    await expect(sendForSignature(mo, job, input())).rejects.toThrow(/did not answer\. Nothing was sent/);
    trouble = { send: "refuse" };
    await expect(sendForSignature(mo, job, input())).rejects.toMatchObject({ code: "validation" });
    expect([docs.size, await state()]).toEqual([0, []]);
  });

  it("is somebody else's when its id is: nothing is said of it", async () => {
    const press = input();
    await sendForSignature(mo, job, press);
    await expect(sendForSignature(seed.admin, job, press)).rejects.toMatchObject({ code: "not_found" });
  });

  it("draws nothing and answers not found while Corsac is not linked", async () => {
    linked.on = false;
    expect(await list()).toBeNull();
    await expect(sendForSignature(mo, job, input())).rejects.toMatchObject({ code: "not_found" });
    expect(await syncSignatures()).toBe(0);
  });
});

describe("the worker", () => {
  it("finds one that went out though its answer was lost, and never sends one that did not", async () => {
    trouble = { send: "lost" };
    const press = input();
    // Neither sent nor refused, and the same press again makes no second document.
    for (let i = 0; i < 2; i++) expect(await sendForSignature(mo, job, press)).toEqual({ status: "sending", emailed: null });
    expect([await state(), made("make"), made("send")]).toEqual([["sending"], 1, 1]);
    trouble = {};
    expect(await syncSignatures()).toBe(0); // still under way, for all it knows
    await later();
    expect(await syncSignatures()).toBe(1);
    expect([await state(), await notices()]).toEqual([["sent"], []]);

    trouble = { send: "down" };
    expect((await sendForSignature(mo, job, input({ title: "Second" }))).status).toBe("sending");
    await later();
    const sends = made("send");
    // A draft Corsac will not let go of keeps its row until it does.
    trouble = { delete: "refuse" };
    await syncSignatures();
    expect(await state()).toEqual(["sending", "sent"]);
    trouble = {};
    expect(await syncSignatures()).toBe(1);
    expect([made("send"), docs.size, await state()]).toEqual([sends, 1, ["sent"]]);
    expect(await notices()).toEqual([{ recipient_id: mo.principal.id, message: "“Second” was not sent for signature. Send it again." }]);
  });

  it("tells whoever sent it how it ended, once", async () => {
    await sendForSignature(mo, job, input());
    expect(await syncSignatures()).toBe(0);
    trouble = { read: "down" };
    expect(await syncSignatures()).toBe(0);
    trouble = {};
    const doc = docs.get("doc_1")!;
    Object.assign(doc, { status: "completed", completedAt: AT, recipients: doc.recipients.map((r) => ({ ...r, completedAt: r.role === "signer" ? AT : null })) });
    expect(await syncSignatures()).toBe(1);
    expect(await syncSignatures()).toBe(0);
    expect((await list())!.requests).toMatchObject([{ status: "completed", endedAt: AT, people: [{ signed: true }, { signed: false }] }]);
    expect(await notices()).toEqual([{ recipient_id: mo.principal.id, message: "“Work order: Boiler” was signed by everyone." }]);
  });

  it("leaves one Corsac no longer knows as it was: a changed key hears the same of every document", async () => {
    await sendForSignature(mo, job, input());
    docs.clear();
    expect(await syncSignatures()).toBe(0);
    expect(await state()).toEqual(["sent"]);
  });
});

describe("who signs", () => {
  const LARKMOOR = { id: "cmp_larkmoor", name: "Larkmoor Freight", website: null, location: null, url: "https://crm.test.invalid/companies/cmp_larkmoor" };
  const people = [{ contactId: "cnt_priya", name: "Priya Anand", email: "priya@larkmoor.example" }];

  it("is offered from the client's people in Fennec, as the person sending; no client, no place or no answer offers nobody", async () => {
    company = { state: "found", company: LARKMOOR, people, more: false };
    expect([await signersOf(mo, job), asked]).toEqual([null, []]);
    const account = await makeClientAccount(seed, { key: "larkmoor", name: "Larkmoor" });
    await run(seed.admin, ({ tx }) => tx.execute(sql`UPDATE client_account SET fennec_company_id = 'cmp_larkmoor' WHERE id = ${account.id}`));
    // The board is the client's: its records are too.
    await run(seed.admin, ({ tx }) => tx.execute(sql`UPDATE board SET client_account_id = ${account.id} WHERE key = 'jobs'`));
    expect(await signersOf(mo, job)).toEqual({ client: "Larkmoor Freight", people: [{ name: "Priya Anand", email: "priya@larkmoor.example" }] });
    expect(asked).toEqual([{ companyId: "cmp_larkmoor", viewerEmail: mo.principal.email, people: true }]);
    for (const answer of [{ state: "no_access" }, { state: "gone" }, null]) { company = answer; expect(await signersOf(mo, job)).toBeNull(); }
    asked = [];
    for (const who of [looker, guest, agent]) await expect(signersOf(who, job)).rejects.toMatchObject({ code: "forbidden" });
    expect(asked).toEqual([]);
  });
});

describe("the signed copy", () => {
  const id = async () => (await list())!.requests[0]!.id;
  const sign = async () => { Object.assign(docs.get("doc_1")!, { status: "completed", completedAt: AT }); await syncSignatures(); };

  it("opens from the record once it is signed, for those who could send it, and nobody else", async () => {
    await sendForSignature(mo, job, input());
    await expect(signedCopy(mo, job, await id())).rejects.toMatchObject({ code: "not_found" });
    await sign();
    expect((await list())!.requests).toMatchObject([{ copy: true }]);
    const { title, bytes } = await signedCopy(mo, job, await id());
    expect([title, new TextDecoder().decode(bytes)]).toEqual(["Work order: Boiler", "%PDF-signed"]);
    expect((await signedCopy(seed.admin, job, await id())).title).toBe("Work order: Boiler");
    expect((await list(looker))!.requests).toMatchObject([{ status: "completed", copy: false }]);
    for (const who of [looker, guest, agent]) await expect(signedCopy(who, job, await id())).rejects.toMatchObject({ code: "not_found" });
    trouble = { download: "down" };
    await expect(signedCopy(mo, job, await id())).rejects.toThrow(/did not answer/);
  });

  it("is kept from a colleague who cannot see all it was filled from", async () => {
    await resetDb();
    const w = await rworld();
    await sendForSignature(w.seed.admin, w.j1.id, input());
    await sign();
    const [as, forMo] = [(await list(w.seed.admin, w.j1.id))!.requests[0]!, (await list(w.mo, w.j1.id))!];
    expect([as.copy, forMo.canCancel, forMo.requests[0]!.copy]).toEqual([true, true, false]);
    await expect(signedCopy(w.mo, w.j1.id, as.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("cancelling", () => {
  const only = async () => (await list())!.requests[0]!.id;
  it("voids it in Corsac; whoever sent it hears when somebody else did", async () => {
    await sendForSignature(mo, job, input());
    await expect(cancelSignature(looker, job, await only())).rejects.toMatchObject({ code: "forbidden" });
    expect(await cancelSignature(seed.admin, job, await only())).toBe("voided");
    expect([docs.get("doc_1")!.status, (await notices()).map((n) => n.message)]).toEqual(["voided", ["“Work order: Boiler” was cancelled."]]);
    expect(await cancelSignature(mo, job, await only())).toBe("voided");
    expect(made("void")).toBe(1);
  });

  it("counts as cancelled when Corsac took it and then did not answer", async () => {
    await sendForSignature(mo, job, input());
    trouble = { read: "down" };
    expect(await cancelSignature(mo, job, await only())).toBe("voided");
    expect([await state(), await notices()]).toEqual([["voided"], []]);
  });

  it("still works on an archived record, which is not deleted for good while something is out", async () => {
    await sendForSignature(mo, job, input());
    await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: job }));
    const purge = () => run(seed.admin, (ctx) => purgeRecord(ctx, { recordId: job, confirmTitle: "Boiler" }));
    await expect(purge()).rejects.toThrow(/still out for signature/);
    expect(await list()).toMatchObject({ canSend: false, canCancel: true });
    expect(await cancelSignature(mo, job, await only())).toBe("voided");
    await purge();
  });

  it("says how it stands when it was signed first", async () => {
    await sendForSignature(mo, job, input());
    Object.assign(docs.get("doc_1")!, { status: "completed", completedAt: AT });
    expect(await cancelSignature(mo, job, await only())).toBe("completed");
    await expect(cancelSignature(mo, job, newId())).rejects.toMatchObject({ code: "not_found" });
  });
});
