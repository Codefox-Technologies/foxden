import { eq } from "drizzle-orm";
import { iso, strArg, UNTRUSTED_CONTENT_NOTE } from "@codefox/shared/mcp/tool-kit.ts";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";
import { getDb } from "@/lib/db/client";
import { contacts, prospects, type ProspectState, type ReasonKind } from "@/lib/db/schema";
import { checkAddress } from "@/lib/outbound/address-check";
import { checkUkCompany } from "@/lib/outbound/companies-house";
import { getProspect, listProspects, markProspect, setProspectFacts, type ProspectRow, type RuleAnswer } from "@/lib/outbound/prospects";
import { addReason, REASON_KINDS } from "@/lib/outbound/reasons";
import { ADDRESS_CHECK_WORDS, PROSPECT_COPY } from "@/lib/outbound/words";

/** Nothing here sends anything; a reason is only words. */

/** It reads the domain's mail exchangers from DNS, and lands on the same verdict however often. */
const OPEN_CHECK = { ...CHANGE, openWorldHint: true } as const;
const OPEN_READ = { ...READ, openWorldHint: true } as const;

const rowOf = (p: ProspectRow) => ({
  contact_id: p.contactId,
  name: p.name,
  email: p.email,
  title: p.title,
  company: p.company,
  region: p.region,
  region_how: p.regionHow,
  state: p.state,
  source: p.source,
  owner_email: p.ownerEmail,
  address_check: p.addressCheck,
  rule: p.answer,
  rule_words: p.answerWords,
  reasons: p.reasons.map((r) => ({ id: r.id, kind: r.kind, words: r.words, source_url: r.sourceUrl, seen_at: iso(r.seenAt), about_company: r.company })),
  fennec_url: p.fennecUrl,
  score: p.score,
  score_band: p.band,
  industry: p.industry,
  company_size: p.size,
});

const ANSWERS: readonly RuleAnswer[] = ["reachable", "ask_first", "left_out"];
const STATES: readonly ProspectState[] = ["new", "ready", "in_sequence", "reached", "replied", "not_a_fit", "left_alone"];

const listProspectsTool: Tool = {
  def: {
    name: "list_prospects",
    title: "List prospects",
    description:
      "List the people outreach may write to, with their reasons to write now and what the rule that applies answers for a first email " +
      "(reachable, ask_first, left_out, with the rule's sentence). Filters: has a reason, the rule's answer, state, region. " +
      `Returns { prospects, next }. ${UNTRUSTED_CONTENT_NOTE}`,
    inputSchema: {
      type: "object",
      properties: {
        has_reason: { type: "boolean", description: "Only people with a reason in force" },
        rule: { type: "string", enum: [...ANSWERS], description: "Only this answer of the rule" },
        state: { type: "string", enum: [...STATES], description: "Only this state" },
        region: { type: "string", description: "Two letters" },
        score_at_least: { type: "number", description: "Only people whose marketing score is at least this" },
        score_band: { type: "string", description: "Only people in this score band: a threshold_id from get_scoring" },
        cursor: { type: "string", description: "The `next` of the page before" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "At most 100" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const rule = strArg(args.rule) as RuleAnswer;
    const state = strArg(args.state) as ProspectState;
    const page = await listProspects(
      getDb(),
      {
        hasReason: typeof args.has_reason === "boolean" ? args.has_reason : null,
        answer: ANSWERS.includes(rule) ? rule : null,
        state: STATES.includes(state) ? state : null,
        region: strArg(args.region).toUpperCase() || null,
        scoreAtLeast: typeof args.score_at_least === "number" && Number.isFinite(args.score_at_least) ? args.score_at_least : null,
        band: strArg(args.score_band) || null,
      },
      { cursor: strArg(args.cursor) || null, limit: typeof args.limit === "number" ? Math.min(args.limit, 100) : 25 },
    );
    return answer({ prospects: page.rows.map(rowOf), next: page.next });
  },
};

const getProspectTool: Tool = {
  def: {
    name: "get_prospect",
    title: "Get a prospect",
    description: `Read one person as outreach knows them: reasons, region and how it was found, the address check, the rule's answer. Returns the prospect. ${UNTRUSTED_CONTENT_NOTE}`,
    inputSchema: { type: "object", properties: { contact_id: { type: "string", description: "The contact" } }, required: ["contact_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const p = await getProspect(getDb(), strArg(args.contact_id));
    return p ? answer(rowOf(p)) : refuse(PROSPECT_COPY.noProspect);
  },
};

const markProspectTool: Tool = {
  def: {
    name: "mark_prospect",
    title: "Mark a prospect",
    description:
      "Mark a person ready, not a fit, back to new, or left alone. Left alone is a stop: every sequence of theirs ends, the address goes " +
      "on the do-not-mail list and Fennec is told. Never held. Returns { state }.",
    inputSchema: {
      type: "object",
      properties: { contact_id: { type: "string", description: "The contact" }, state: { type: "string", enum: ["ready", "not_a_fit", "left_alone", "new"], description: "The state" } },
      required: ["contact_id", "state"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await markProspect(getDb(), ctx.user, "tool", strArg(args.contact_id), strArg(args.state) as ProspectState);
    return "error" in done ? refuse(done.error) : answer(done);
  },
};

const setProspectFactsTool: Tool = {
  def: {
    name: "set_prospect_facts",
    title: "Set what a rule reads about a prospect",
    description:
      "Set a person's region (two letters), whether they subscribe as a company, the page that published their address, or whether they " +
      "are a sole trader; each is recorded with who set it and through what. Returns { set }.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "The contact" },
        region: { type: "string", description: "Two letters, or empty to clear" },
        subscriber: { type: "string", enum: ["corporate", "individual", "unknown"], description: "How they subscribe" },
        published_url: { type: "string", description: "Where the address was published, http or https" },
        sole_trader: { type: "boolean", description: "A sole trader" },
      },
      required: ["contact_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setProspectFacts(getDb(), ctx.user, "tool", strArg(args.contact_id), {
      ...(typeof args.region === "string" ? { region: args.region.trim().toUpperCase() || null } : {}),
      ...(["corporate", "individual", "unknown"].includes(strArg(args.subscriber)) ? { subscriber: strArg(args.subscriber) as "corporate" } : {}),
      ...(typeof args.published_url === "string" ? { publishedUrl: args.published_url.trim() || null } : {}),
      ...(typeof args.sole_trader === "boolean" ? { soleTrader: args.sole_trader } : {}),
    });
    return "error" in done ? refuse(done.error) : answer(done);
  },
};

const addProspectReasonTool: Tool = {
  def: {
    name: "add_prospect_reason",
    title: "Add a reason to write",
    description:
      "Add a reason to write now: one short sentence (3 to 140 characters, no link inside) about a person, or about a company by its " +
      "web domain (shown beside everyone there), with its source link. Kept 60 days. Returns { id }.",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "string", description: "The person" },
        company_domain: { type: "string", description: "Or a company, by its web domain" },
        kind: { type: "string", enum: [...REASON_KINDS], description: "What kind of reason" },
        words: { type: "string", description: "One sentence, 3 to 140 characters" },
        source_url: { type: "string", description: "Where it was seen, http or https" },
        source_ref: { type: "string", description: "An id of what it came from" },
        seen_at: { type: "string", description: "When it was seen (ISO)" },
      },
      required: ["kind", "words"],
    },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const seen = strArg(args.seen_at) ? new Date(strArg(args.seen_at)) : null;
    const done = await addReason(getDb(), ctx.user, {
      contactId: strArg(args.contact_id) || null,
      companyKey: strArg(args.company_domain) || null,
      kind: strArg(args.kind) as ReasonKind,
      words: strArg(args.words),
      sourceUrl: strArg(args.source_url) || null,
      sourceRef: strArg(args.source_ref) || null,
      seenAt: seen && !Number.isNaN(seen.getTime()) ? seen : null,
    }, { source: "agent" });
    return "error" in done ? refuse(done.error) : answer(done);
  },
};

const checkProspectAddress: Tool = {
  def: {
    name: "check_prospect_address",
    title: "Check an address before anyone writes to it",
    description:
      "Check a prospect's email address as Add people does before anyone is written to (an open read of the domain's DNS): " +
      "its form, whether the domain receives mail (MX, asked once a day per domain), whether it is a throwaway service, " +
      "and Fennec's own verdict where it holds one. Never probes a mail server to ask whether the mailbox exists. The " +
      "verdict is kept on the prospect with its time. Returns { verdict, verdict_words, words, at }.",
    inputSchema: {
      type: "object",
      properties: { contact_id: { type: "string", description: "The prospect's contact" } },
      required: ["contact_id"],
    },
    annotations: OPEN_CHECK,
  },
  handler: async (_ctx, args) => {
    const contactId = strArg(args.contact_id);
    const db = getDb();
    const [row] = await db
      .select({ id: prospects.id, email: contacts.email })
      .from(prospects)
      .innerJoin(contacts, eq(contacts.id, prospects.contactId))
      .where(eq(prospects.contactId, contactId));
    if (!row) return refuse(`No contact ${contactId} is a prospect yet: list_prospects names those who are.`);
    const at = new Date();
    const done = await checkAddress(db, row.email, { prospectId: row.id, now: at });
    return answer({ verdict: done.verdict, verdict_words: ADDRESS_CHECK_WORDS[done.verdict], words: done.words, at: at.toISOString() });
  },
};

const checkUkCompanyTool: Tool = {
  def: {
    name: "check_uk_company",
    title: "Check a UK company at Companies House",
    description:
      "Look a UK company up at Companies House by its name or number (an open read with the company's own key): its type and status, " +
      "and whether it is a body corporate, which the GB rule reads. Returns { number, name, type, status, corporate }.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "The company's name" }, number: { type: "string", description: "Its number" } } },
    annotations: OPEN_READ,
  },
  handler: async (_ctx, args) => {
    const done = await checkUkCompany(getDb(), strArg(args.number) || strArg(args.name));
    return "error" in done ? refuse(done.error) : answer({ ...done });
  },
};

export const outboundProspectTools: readonly Tool[] = [
  listProspectsTool,
  getProspectTool,
  markProspectTool,
  setProspectFactsTool,
  addProspectReasonTool,
  checkProspectAddress,
  checkUkCompanyTool,
];
