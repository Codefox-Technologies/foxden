/**
 * The suite graph end to end against running products, as two real people; run by scripts/suite-drill.ts.
 * Bea has no right to the records, so none of their titles may appear anywhere in an answer to her. A
 * product not configured or not reachable is a red line, never a skip.
 */
import { createHash } from "node:crypto";
import {
  buildSuiteMaySee,
  buildSuiteMintRequest,
  readSuiteMintAnswer,
  SUITE_READ_PATH,
  suiteMintKey,
  suiteTarget,
  type SuiteGraphApp,
  type SuiteReadOp,
} from "@codefox/shared/contracts/suite-graph.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import { LIBRARY_APP_ID } from "./app";

export type McpCall = (tool: string, args: Record<string, unknown>) => Promise<{ isError: boolean; data: unknown; text: string }>;

/** The products the drill seeds a record in and reads back. */
const APPS = ["fennec", "recall", "corsac"] as const satisfies readonly SuiteGraphApp[];
type DrillApp = (typeof APPS)[number];
/** A link's prefix for each app, as describe_settings and related name it. */
const PREFIX: Record<DrillApp, "fennec" | "arctic" | "corsac"> = { fennec: "fennec", recall: "arctic", corsac: "corsac" };
const NAME: Record<DrillApp, string> = { fennec: "Fennec", recall: "Arctic", corsac: "Corsac" };
/** What the drill needs of Bea in each product, said when a product lets her see its record. */
const BEA_MUST: Record<DrillApp, string> = {
  fennec: "she must have no Fennec grant in Foxden Admin",
  recall: "the meeting must be private, and she neither invited to it nor given it",
  corsac: "she must not be a Corsac admin, nor be given the document",
};

export interface DrillConfig {
  stamp: string;
  library: {
    ada: McpCall;
    bea: McpCall;
    /** A space Bea reads and AI writes directly in; absent: Ada makes one, visible to the organisation. */
    space?: string;
  };
  /** Ada's Fennec and Corsac MCP; absent: that product is not configured (a red line). */
  fennec?: McpCall | null;
  corsac?: McpCall | null;
  /** Arctic: a private meeting Ada was invited to and Bea was not (`m_` and twelve characters). */
  arcticMeeting?: string | null;
  /** Foxden Admin's origin and Library's feed secret there, to mint reader-bound tokens as Library does. */
  admin?: { origin: string; feedSecret: string } | null;
  /** Each product's origin, as Library's box has it. */
  origins: Partial<Record<SuiteGraphApp, string>>;
  /** Ada's and Bea's Library user ids (the `app_user_id` Admin resolves). */
  people: { ada: string; bea: string };
  /** A PDF for Corsac's document. */
  pdf: Uint8Array;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface DrillLine {
  ok: boolean;
  step: string;
  detail: string;
}

export interface DrillResult {
  ok: boolean;
  lines: DrillLine[];
}

function findId(value: unknown, re: RegExp): string | null {
  if (typeof value === "string") return re.test(value) ? value : null;
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = findId(v, re);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) {
      const hit = findId(v, re);
      if (hit) return hit;
    }
  }
  return null;
}

const ID = { contact: /^cnt_[0-9A-Za-z]+$/, pipeline: /^pip_[0-9A-Za-z]+$/, deal: /^dl_[0-9A-Za-z]+$/, document: /^doc_[0-9A-Za-z]+$/, space: /^spc_[0-9A-Za-z]+$/, page: /^pge_[0-9A-Za-z]+$/ };
const MEETING = /^m_[0-9a-z]{12}$/;

interface Seeded {
  app: DrillApp;
  type: string;
  id: string;
  title: string | null;
}

export async function runSuiteDrill(c: DrillConfig, say: (line: DrillLine) => void = () => {}): Promise<DrillResult> {
  const lines: DrillLine[] = [];
  const line = (ok: boolean, step: string, detail: string) => {
    const l = { ok, step, detail };
    lines.push(l);
    say(l);
    return ok;
  };
  const doFetch = c.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeout = c.timeoutMs ?? 10_000;
  const key = (what: string) => `suite-drill-${c.stamp}-${what}`;
  const switched: DrillApp[] = [];
  const cleanup: Array<() => Promise<void>> = [];

  try {
    const live = new Set<DrillApp>();
    const settings = await c.library.ada("describe_settings", {});
    if (settings.isError) line(false, "Library: describe_settings, as Ada", settings.text || "refused");
    const products = ((settings.data as { suite?: unknown })?.suite ?? []) as Array<{ app: string; on: boolean; live: boolean; waiting_for: string | null }>;
    for (const app of APPS) {
      const p = products.find((x) => x.app === PREFIX[app]);
      if (!p) {
        line(false, `${NAME[app]}: Library's links`, "describe_settings does not name it");
        continue;
      }
      if (p.live) {
        live.add(app);
        line(true, `${NAME[app]}: Library's links`, "live");
        continue;
      }
      if (p.waiting_for !== "switch") {
        line(false, `${NAME[app]}: Library's links`, p.waiting_for === "codefox-admin" ? "Library is not connected to Foxden Admin (CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET)" : `Library does not know ${NAME[app]}'s address (its *_ORIGIN, or CODEFOX_APEX)`);
        continue;
      }
      const on = await c.library.ada("set_suite_links", { app: PREFIX[app], on: true, idempotency_key: key(`on-${app}`) });
      if (on.isError) {
        line(false, `${NAME[app]}: Library's links`, `Ada could not switch them on: ${on.text}`);
        continue;
      }
      switched.push(app);
      live.add(app);
      line(true, `${NAME[app]}: Library's links`, "switched on by Ada for this run");
    }

    const seeded: Seeded[] = [];
    if (!c.fennec) line(false, "Fennec: a deal", "not configured: Ada's codefox gateway connection is needed");
    else {
      const pipelines = await c.fennec("list_pipelines", {});
      const pipelineId = findId(pipelines.data, ID.pipeline);
      const contact = pipelineId ? await c.fennec("create_contact", { firstName: "Suite drill", lastName: c.stamp, companyName: `Suite drill ${c.stamp}`, allowDuplicate: true }) : null;
      const contactId = contact && !contact.isError ? findId(contact.data, ID.contact) : null;
      const title = `Suite drill deal ${c.stamp}`;
      const deal = pipelineId && contactId ? await c.fennec("create_deal", { title, pipelineId, contactId }) : null;
      const dealId = deal && !deal.isError ? findId(deal.data, ID.deal) : null;
      if (!dealId) line(false, "Fennec: a deal", !pipelineId ? "list_pipelines named no pipeline" : !contactId ? `create_contact made no contact: ${contact?.text ?? ""}` : `create_deal made no deal: ${deal?.text ?? ""}`);
      else {
        seeded.push({ app: "fennec", type: "deal", id: dealId, title });
        cleanup.push(async () => {
          await c.fennec!("delete_deal", { dealId, confirm: true });
          if (contactId) await c.fennec!("archive_contact", { contactId, confirm: true });
        });
        line(true, "Fennec: a deal", `${dealId}, "${title}", made by Ada over Fennec's MCP`);
      }
    }
    if (!c.arcticMeeting) line(false, "Arctic: a private meeting", "not configured: name a private meeting Ada was invited to and Bea was not (Arctic has no tool that makes one)");
    else if (!MEETING.test(c.arcticMeeting)) line(false, "Arctic: a private meeting", `${c.arcticMeeting} is not a meeting's id (m_ and twelve characters)`);
    else {
      seeded.push({ app: "recall", type: "meeting", id: c.arcticMeeting, title: null });
      line(true, "Arctic: a private meeting", `${c.arcticMeeting}, named by the operator`);
    }
    if (!c.corsac) line(false, "Corsac: a document", "not configured: Ada's codefox gateway connection is needed");
    else {
      const title = `Suite drill document ${c.stamp}`;
      const made = await c.corsac("create_document", { title, filename: `suite-drill-${c.stamp}.pdf`, pdf_base64: Buffer.from(c.pdf).toString("base64") });
      const documentId = !made.isError ? findId(made.data, ID.document) : null;
      if (!documentId) line(false, "Corsac: a document", `create_document made no document: ${made.text}`);
      else {
        seeded.push({ app: "corsac", type: "document", id: documentId, title });
        cleanup.push(async () => {
          await c.corsac!("delete_document", { document_id: documentId, confirm: true });
        });
        line(true, "Corsac: a document", `${documentId}, "${title}", made by Ada over Corsac's MCP`);
      }
    }

    /** Admin's mint call, as Library's client makes it: a token or a refusal per ask, or null for no answer. */
    const mintFor = async (appUserId: string, app: DrillApp, op: SuiteReadOp) => {
      if (!c.admin) return null;
      const request = buildSuiteMintRequest({ appUserId, asks: [{ app, op }] });
      const minted = await askPeer(readTokensMint, request, {
        from: LIBRARY_APP_ID, to: "management", peer: { origin: c.admin.origin, secret: c.admin.feedSecret }, timeoutMs: timeout, fetchImpl: doFetch,
      });
      return readSuiteMintAnswer(minted.ok ? minted.data : null, request).get(suiteMintKey(app, op)) ?? null;
    };
    /** One may-see call to a product with one token: its status, and the records it answered (ref and title). */
    const read = async (s: Seeded, token: string) => {
      const origin = c.origins[s.app]!;
      try {
        const res = await doFetch(`${origin.replace(/\/+$/, "")}${SUITE_READ_PATH}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(buildSuiteMaySee([{ type: s.type, id: s.id }])),
          redirect: "error",
          signal: AbortSignal.timeout(timeout),
        });
        const raw = (res.ok ? await res.json().catch(() => null) : null) as { records?: Array<{ ref?: unknown; title?: unknown }> } | null;
        const mine = (raw?.records ?? []).find((r) => r.ref === `${s.type}/${s.id}`);
        return { status: res.status, seen: !!mine, title: typeof mine?.title === "string" ? mine.title : null };
      } catch {
        return { status: 0, seen: false, title: null };
      }
    };
    /** May this person see the record, by the product's own answer: why not, when not. */
    const asked = async (person: string, s: Seeded) => {
      const token = await mintFor(person, s.app, "may_see");
      if (!token) return { seen: false, title: null, why: "Admin did not answer" };
      if (!token.ok) return { seen: false, title: null, why: `Admin refused: ${token.refused}` };
      const answer = await read(s, token.token);
      return { ...answer, why: answer.status === 200 ? `${NAME[s.app]} left it out` : `${NAME[s.app]} answered ${answer.status || "nothing"}` };
    };

    if (!c.admin) line(false, "Foxden Admin", "not configured: Admin's origin and Library's feed secret there are needed to mint reader-bound tokens");
    for (const s of seeded) {
      if (!c.admin) break;
      if (!c.origins[s.app]) {
        line(false, `${NAME[s.app]}: answers for itself`, `no origin for ${NAME[s.app]}`);
        continue;
      }
      const ref = `${s.type}/${s.id}`;
      const ada = await asked(c.people.ada, s);
      if (ada.seen && s.title === null) s.title = ada.title;
      line(ada.seen, `${NAME[s.app]}: Ada may see ${ref}`, ada.seen ? `yes, "${ada.title}"` : ada.why);
      const bea = await asked(c.people.bea, s);
      line(!bea.seen, `${NAME[s.app]}: Bea may not see ${ref}`, bea.seen ? `${NAME[s.app]} said yes to Bea: ${BEA_MUST[s.app]}` : bea.why);
    }

    let spaceId = c.library.space ?? null;
    if (!spaceId) {
      const made = await c.library.ada("create_space", { name: `Suite drill ${c.stamp}`, kind: "team", visibility: "org", idempotency_key: key("space") });
      spaceId = made.isError ? null : findId(made.data, ID.space);
      line(spaceId !== null, "Library: a space Bea reads", spaceId ? `${spaceId}, made by Ada, visible to the organisation` : `create_space refused: ${made.text}`);
    }
    // Each link's shown text is not the record's title, so a title in Bea's answer can only have come from the product.
    const shown: Record<DrillApp, string> = { fennec: "the renewal", recall: "our call", corsac: "the paper" };
    const linkOf = (s: Seeded) => `[[${suiteTarget({ app: s.app, type: s.type, id: s.id })}|${shown[s.app]}]]`;
    let pageId: string | null = null;
    if (spaceId && seeded.length) {
      const markdown = [`# Suite drill ${c.stamp}`, "", ...seeded.map((s) => `${NAME[s.app]}: ${linkOf(s)}.`), ""].join("\n");
      const saved = await c.library.ada("save_page", { space: spaceId, title: `Suite drill ${c.stamp}`, markdown, base_version: null, idempotency_key: key("page") });
      pageId = saved.isError ? null : findId(saved.data, ID.page);
      line(pageId !== null, "Library: Ada links them", pageId ? `${pageId} links ${seeded.map((s) => `${s.app}:${s.type}`).join(", ")}` : `save_page refused: ${saved.text}`);
    }
    if (pageId) {
      const mine = await c.library.ada("related", { page_id: pageId, suite: true });
      const records = ((mine.data as { records?: unknown })?.records ?? []) as Array<{ ref: string; title: string }>;
      const unanswered = ((mine.data as { suite_unanswered?: unknown })?.suite_unanswered ?? []) as string[];
      for (const s of seeded) {
        const target = suiteTarget({ app: s.app, type: s.type, id: s.id });
        const r = records.find((x) => x.ref === target);
        const ok = !!r && (s.title === null || r.title === s.title) && live.has(s.app);
        line(
          ok,
          `Library: related follows ${PREFIX[s.app]} for Ada`,
          ok ? `"${r!.title}"` : !live.has(s.app) ? "its links are not live" : unanswered.includes(PREFIX[s.app]) ? `${NAME[s.app]} did not answer Library` : r ? `titled "${r.title}", not "${s.title}"` : "not among related's records",
        );
      }
      const titles = new Map(seeded.map((s) => [s.app, s.title ?? records.find((r) => r.ref === suiteTarget(s))?.title ?? null]));
      const readable = await c.library.bea("read_page", { page_id: pageId });
      line(!readable.isError, "Library: Bea reads the page", readable.isError ? `she cannot, so the next check would prove nothing: ${readable.text}` : "yes, with the links' shown words");
      const theirs = await c.library.bea("related", { page_id: pageId, suite: true });
      const said = JSON.stringify(theirs.data ?? null) + theirs.text;
      const beaRecords = ((theirs.data as { records?: unknown })?.records ?? []) as unknown[];
      const beaEdges = ((theirs.data as { record_edges?: unknown })?.record_edges ?? []) as unknown[];
      line(!theirs.isError && beaRecords.length === 0 && beaEdges.length === 0, "Library: Bea sees no record and no edge", theirs.isError ? `related refused: ${theirs.text}` : `${beaRecords.length} records, ${beaEdges.length} edges`);
      for (const s of seeded) {
        const title = titles.get(s.app);
        const leaked = !!title && said.includes(title);
        line(!leaked, `Library: Bea sees no title from ${NAME[s.app]}`, leaked ? `"${title}" is in her answer` : title ? `"${title}" is nowhere in her answer` : "no title to look for (Ada saw none)");
      }
    }

    for (const s of seeded) {
      if (!c.admin || !c.origins[s.app]) {
        line(false, `${NAME[s.app]}: a replayed token is refused`, !c.admin ? "no Admin to mint one" : `no origin for ${NAME[s.app]}`);
        continue;
      }
      const token = await mintFor(c.people.ada, s.app, "may_see");
      if (!token?.ok) {
        line(false, `${NAME[s.app]}: a replayed token is refused`, `Admin minted no token for Ada: ${token ? token.refused : "no answer"}`);
        continue;
      }
      const first = await read(s, token.token);
      const again = await read(s, token.token);
      const ok = first.status === 200 && first.seen && (again.status === 401 || again.status === 403);
      line(ok, `${NAME[s.app]}: a replayed token is refused`, `first use ${first.status || "no answer"}, the replay ${again.status || "no answer"}`);
    }
  } finally {
    for (const undo of cleanup.reverse()) await undo().catch(() => {});
    for (const app of switched) await c.library.ada("set_suite_links", { app: PREFIX[app], on: false, idempotency_key: key(`off-${app}`) }).catch(() => null);
  }
  const ok = lines.length > 0 && lines.every((l) => l.ok);
  return { ok, lines };
}

export const drillStamp = (now = new Date()) => `${now.toISOString().slice(0, 10).replaceAll("-", "")}${createHash("sha256").update(String(now.getTime()) + Math.random()).digest("hex").slice(0, 6)}`;
