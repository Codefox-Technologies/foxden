import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import {
  growthAllowEmailRequestSchema,
  growthAllowEmailResponseSchema,
  type GrowthAllowEmailRequest,
  type GrowthAllowEmailResponse,
  GROWTH_CONTACTS_DEFAULT_PAGE,
  GROWTH_CONTACTS_MAX_PAGE,
  GROWTH_COMPANIES_MAX_PAGE,
  GROWTH_DEALS_MAX_PAGE,
  growthCompaniesRequestSchema,
  growthCompaniesResponseSchema,
  type GrowthCompany,
  type GrowthScoreEvent,
  growthPersonLeadRequestSchema,
  type GrowthPersonLeadRequest,
  growthContactsRequestSchema,
  growthContactsResponseSchema,
  growthDealsRequestSchema,
  growthDealsResponseSchema,
  growthLeadRequestSchema,
  growthLeadResponseSchema,
  growthNoteRequestSchema,
  growthNoteResponseSchema,
  growthTimelineBatchSchema,
  growthTimelineReceiptSchema,
  growthUnsubscribeRequestSchema,
  growthUnsubscribeResponseSchema,
  type GrowthContact,
  type GrowthDeal,
  type GrowthDealsResponse,
  type GrowthLeadRequest,
  type GrowthLeadResponse,
  type GrowthNoteRequest,
  type GrowthTaskEvent,
  type GrowthTimelineBatch,
  type GrowthTimelineEvent,
  type GrowthUnsubscribeRequest,
  growthHandOverRequestSchema,
  growthHandOverResponseSchema,
  growthSequencesRequestSchema,
  growthSequencesResponseSchema,
  type GrowthHandedSequence,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { verifyPairRequest } from "@codefox/shared/contracts/door.ts";
import { companiesChanged, contactAllowEmail, contactNote, contactRefuseEmail, contactsChanged, dealsChanged, leadFromMention, leadFromPerson, sequencesHandOver, sequencesRead, timelineTell } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { SUITE_CALL_PATH, SUITE_DOOR_HEADER } from "@codefox/shared/suite/message.ts";

/**
 * A stand-in Fennec: an HTTP server that speaks the link's real contract. Every request must carry a good signature,
 * and every request and answer is read through the contract's schemas. `down` makes it hang up on every request;
 * `fail` makes the next requests to a door answer 500.
 */
export const FIXTURES = JSON.parse(readFileSync(new URL("../../packages/shared/src/contracts/fixtures/growth-fennec.json", import.meta.url), "utf8")) as {
  contactsPage: { contacts: GrowthContact[] };
  timelineBatch: GrowthTimelineBatch;
  leadRequest: GrowthLeadRequest;
  noteRequest: GrowthNoteRequest;
};

type Door = "contacts" | "unsubscribe" | "timeline" | "deals" | "lead" | "note" | "companies" | "person";

const OUTREACH_FACTS = ["country", "phoneCountry", "hasPhone", "doNotCall", "linkedinUrl", "emailStatus", "ownerEmail", "leadId", "inbound"] as const;

export class StandInFinding {
  /** Answers a message about sequences, or null when it is not one of them. */
  answer(message: string, body: unknown): unknown {
    if (message === sequencesRead.name) {
      growthSequencesRequestSchema.parse(body);
      return growthSequencesResponseSchema.parse({ handedAt: this.handedAt, sequences: this.sequences });
    }
    if (message === sequencesHandOver.name) {
      this.handOvers.push(growthHandOverRequestSchema.parse(body).actorEmail);
      // As Fennec: a repeat answers the same snapshot.
      const replay = this.handedAt !== null;
      this.handedAt ??= new Date().toISOString();
      return growthHandOverResponseSchema.parse({ ok: true, replay, handedAt: this.handedAt, sequences: this.sequences });
    }
    return null;
  }
  sequences: GrowthHandedSequence[] = [];
  handedAt: string | null = null;
  readonly handOvers: string[] = [];
  resetSequences(): void {
    this.sequences = [];
    this.handedAt = null;
    this.handOvers.length = 0;
  }
}

export class StandInFennec {
  readonly contacts = new Map<string, GrowthContact>();
  readonly finding = new StandInFinding();
  readonly unsubscribes: GrowthUnsubscribeRequest[] = [];
  readonly batches: GrowthTimelineBatch[] = [];
  readonly timeline = new Map<string, GrowthTimelineEvent>();
  readonly leadRequests: GrowthLeadRequest[] = [];
  readonly noteRequests: GrowthNoteRequest[] = [];
  /** `personDoor` false is a Fennec that predates the door (404). */
  readonly personRequests: GrowthPersonLeadRequest[] = [];
  personDoor = true;
  /** False: a Fennec that predates the door (404); `heldThere` have used Fennec's own link. */
  readonly allowRequests: GrowthAllowEmailRequest[] = [];
  allowDoor = true;
  readonly heldThere = new Set<string>();
  readonly askedStops = new Map<string, string[]>();
  readonly leads = new Map<string, GrowthLeadResponse>();
  readonly notes = new Map<string, string>();
  readonly requests: Record<Door, number> = { contacts: 0, unsubscribe: 0, timeline: 0, deals: 0, lead: 0, note: 0, companies: 0, person: 0 };
  /** `dealsDoor` false is a Fennec that predates the door (404). */
  readonly deals = new Map<string, GrowthDeal>();
  dealsDoor = true;
  /** `companiesDoor` false is a Fennec that predates it (404). */
  readonly companies = new Map<string, GrowthCompany>();
  companiesDoor = true;
  /** The newest `at` wins, null clears it. */
  readonly scores = new Map<string, GrowthScoreEvent>();
  defaultCurrency = "USD";
  timeZone = "Africa/Johannesburg";
  down = false;
  /** How far behind its own clock Fennec says its answer is (`horizon`): over a minute, and a send may not go on it. */
  lagMs = 0;
  /** Null: a Fennec that predates them, which sends none. */
  pipelines: NonNullable<GrowthDealsResponse["pipelines"]> | null = null;
  leadStages: NonNullable<GrowthDealsResponse["leadStages"]> | null = null;
  readonly tasks = new Map<string, GrowthTaskEvent>();
  /** Null: an older Fennec, which lists none. */
  kinds: string[] | null = null;
  /** Answer as a Fennec that predates guides' downloads: a batch carrying one is refused (400). */
  refuseDownloads = false;
  readonly fail: Record<Door, number> = { contacts: 0, unsubscribe: 0, timeline: 0, deals: 0, lead: 0, note: 0, companies: 0, person: 0 };
  failStatus = 500;
  private seq = 0;
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  origin = "";

  constructor(readonly secret: string) {}

  /** A stamp later than every one before it, in Postgres' microsecond form. */
  stamp(): string {
    const us = BigInt(Date.now()) * 1000n + BigInt(++this.seq);
    const ms = Number(us / 1000n);
    return `${new Date(ms).toISOString().slice(0, 19)}.${String(us % 1_000_000n).padStart(6, "0")}Z`;
  }

  put(c: Partial<GrowthContact> & { id: string; email?: string }): GrowthContact {
    const was = this.contacts.get(c.id);
    const next: GrowthContact = {
      id: c.id,
      email: c.email ?? was?.email ?? `${c.id}@fennec.test`,
      firstName: c.firstName !== undefined ? c.firstName : (was?.firstName ?? null),
      lastName: c.lastName !== undefined ? c.lastName : (was?.lastName ?? null),
      company: c.company !== undefined ? c.company : (was?.company ?? null),
      jobTitle: c.jobTitle !== undefined ? c.jobTitle : (was?.jobTitle ?? null),
      leadSource: c.leadSource !== undefined ? c.leadSource : (was?.leadSource ?? null),
      ...(c.leadStage !== undefined || was?.leadStage !== undefined ? { leadStage: c.leadStage !== undefined ? c.leadStage : (was?.leadStage ?? null) } : {}),
      ...(c.companyId !== undefined || was?.companyId !== undefined ? { companyId: c.companyId !== undefined ? c.companyId : (was?.companyId ?? null) } : {}),
      unsubscribedAt: c.unsubscribedAt !== undefined ? c.unsubscribedAt : (was?.unsubscribedAt ?? null),
      archivedAt: c.archivedAt !== undefined ? c.archivedAt : (was?.archivedAt ?? null),
      updatedAt: this.stamp(),
      url: `${this.origin}/contacts/${c.id}`,
      ...OUTREACH_FACTS.reduce((facts, k) => (c[k] !== undefined ? { ...facts, [k]: c[k] } : was?.[k] !== undefined ? { ...facts, [k]: was[k] } : facts), {} as Partial<GrowthContact>),
    };
    this.contacts.set(c.id, next);
    return next;
  }

  putFixtures(): GrowthContact[] {
    return FIXTURES.contactsPage.contacts.map((c) => this.put({ ...c }));
  }

  remove(id: string): void {
    this.contacts.delete(id);
  }

  putDeal(d: Partial<GrowthDeal> & { id: string }): GrowthDeal {
    const was = this.deals.get(d.id);
    const next: GrowthDeal = {
      id: d.id,
      title: d.title ?? was?.title ?? d.id,
      status: d.status ?? was?.status ?? "open",
      valueMinor: d.valueMinor !== undefined ? d.valueMinor : (was?.valueMinor ?? null),
      currency: d.currency ?? was?.currency ?? this.defaultCurrency,
      openedAt: d.openedAt ?? was?.openedAt ?? new Date().toISOString(),
      wonAt: d.wonAt !== undefined ? d.wonAt : (was?.wonAt ?? null),
      lostAt: d.lostAt !== undefined ? d.lostAt : (was?.lostAt ?? null),
      signedAt: d.signedAt !== undefined ? d.signedAt : (was?.signedAt ?? null),
      contactIds: d.contactIds ?? was?.contactIds ?? [],
      companyId: d.companyId !== undefined ? d.companyId : (was?.companyId ?? null),
      companyName: d.companyName !== undefined ? d.companyName : (was?.companyName ?? null),
      isTest: d.isTest ?? was?.isTest ?? false,
      updatedAt: this.stamp(),
      url: d.url ?? `${this.origin}/deals/${d.id}`,
      ...(d.stageId !== undefined || was?.stageId !== undefined
        ? {
            pipelineId: d.pipelineId !== undefined ? d.pipelineId : (was?.pipelineId ?? null),
            stageId: d.stageId !== undefined ? d.stageId : (was?.stageId ?? null),
            // Unless the caller says when.
            stageEnteredAt: d.stageEnteredAt !== undefined ? d.stageEnteredAt : d.stageId !== undefined && d.stageId !== was?.stageId ? new Date().toISOString() : (was?.stageEnteredAt ?? null),
          }
        : {}),
    };
    this.deals.set(d.id, next);
    return next;
  }

  putCompany(c: Partial<GrowthCompany> & { id: string }): GrowthCompany {
    const was = this.companies.get(c.id);
    const next: GrowthCompany = {
      id: c.id,
      name: c.name ?? was?.name ?? c.id,
      websiteHost: c.websiteHost !== undefined ? c.websiteHost : (was?.websiteHost ?? null),
      vertical: c.vertical !== undefined ? c.vertical : (was?.vertical ?? null),
      companySize: c.companySize !== undefined ? c.companySize : (was?.companySize ?? null),
      location: c.location !== undefined ? c.location : (was?.location ?? null),
      isTest: c.isTest ?? was?.isTest ?? false,
      updatedAt: this.stamp(),
      url: `${this.origin}/companies/${c.id}`,
    };
    this.companies.set(c.id, next);
    return next;
  }

  reset(): void {
    this.contacts.clear();
    this.deals.clear();
    this.dealsDoor = true;
    this.companies.clear();
    this.companiesDoor = true;
    this.scores.clear();
    this.requests.companies = this.fail.companies = 0;
    this.timeZone = "Africa/Johannesburg";
    this.unsubscribes.length = 0;
    this.batches.length = 0;
    this.timeline.clear();
    this.leadRequests.length = this.noteRequests.length = this.personRequests.length = 0;
    this.personDoor = this.allowDoor = true;
    this.allowRequests.length = 0;
    this.heldThere.clear();
    this.askedStops.clear();
    this.requests.person = this.fail.person = 0;
    this.leads.clear();
    this.notes.clear();
    this.requests.contacts = this.requests.unsubscribe = this.requests.timeline = this.requests.deals = this.requests.lead = this.requests.note = 0;
    this.fail.contacts = this.fail.unsubscribe = this.fail.timeline = this.fail.deals = this.fail.lead = this.fail.note = 0;
    this.failStatus = 500;
    this.down = false;
    this.lagMs = 0;
    this.kinds = null;
    this.pipelines = null;
    this.leadStages = null;
    this.tasks.clear();
    this.refuseDownloads = false;
  }

  async listen(port: number): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server!.listen(port, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${port}`;
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (this.down) {
      req.socket.destroy();
      return;
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const headers = { get: (name: string) => (req.headers[name.toLowerCase()] as string | undefined) ?? null };
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", [SUITE_DOOR_HEADER]: "1" });
      res.end(JSON.stringify(body));
    };
    if (req.url !== SUITE_CALL_PATH || !verifyPairRequest({ path: SUITE_CALL_PATH, rawBody: raw, headers, secret: this.secret }).ok) return send(401, { error: "bad_signature" });
    const { message, data: body } = JSON.parse(raw) as { message: string; data: unknown };
    // A Fennec that predates a message does not know it.
    const unknown = () => send(404, { error: "unknown_message" });
    if (message === contactAllowEmail.name) return this.allowDoor ? send(200, growthAllowEmailResponseSchema.parse(this.allowEmail(growthAllowEmailRequestSchema.parse(body)))) : unknown();
    const doors: Record<string, Door> = { [contactsChanged.name]: "contacts", [contactRefuseEmail.name]: "unsubscribe", [timelineTell.name]: "timeline", [leadFromMention.name]: "lead", [contactNote.name]: "note", ...(this.personDoor ? { [leadFromPerson.name]: "person" as const } : {}), ...(this.dealsDoor ? { [dealsChanged.name]: "deals" as const } : {}), ...(this.companiesDoor ? { [companiesChanged.name]: "companies" as const } : {}) };
    const door: Door | null = doors[message] ?? null;
    if (!door) {
      // A body the contract refuses is a 400, as Fennec's door answers it, never a request left hanging.
      let found: unknown;
      try {
        found = this.finding.answer(message, body);
      } catch {
        return send(400, { error: "invalid_body" });
      }
      return found ? send(200, found) : unknown();
    }
    this.requests[door]++;
    if (this.fail[door] > 0) {
      this.fail[door]--;
      return send(this.failStatus, { error: "stand-in failure" });
    }
    if (door === "contacts") return send(200, growthContactsResponseSchema.parse(this.page(growthContactsRequestSchema.parse(body))));
    if (door === "unsubscribe") return send(200, growthUnsubscribeResponseSchema.parse(this.unsubscribe(growthUnsubscribeRequestSchema.parse(body))));
    if (door === "deals") return send(200, growthDealsResponseSchema.parse(this.dealsPage(growthDealsRequestSchema.parse(body))));
    if (door === "companies") return send(200, growthCompaniesResponseSchema.parse(this.companiesPage(growthCompaniesRequestSchema.parse(body))));
    // A Fennec older than guides' downloads: its schema has no such kind, so it refuses such a batch whole.
    if (this.refuseDownloads && (body as { events?: Array<{ kind?: unknown }> }).events?.some((e) => e.kind === "downloaded")) return send(400, { error: "invalid_body" });
    if (door === "lead") {
      const lead = growthLeadRequestSchema.safeParse(body);
      if (!lead.success) return send(400, { error: "invalid_body" });
      this.leadRequests.push(lead.data);
      const had = this.leads.get(lead.data.mentionId);
      if (had) return send(200, growthLeadResponseSchema.parse({ ...had, created: false }));
      // As Fennec does, an address that already has an open lead folds this mention into that lead.
      const open = lead.data.email ? this.leadRequests.findIndex((r) => r.email === lead.data.email && r.mentionId !== lead.data.mentionId) : -1;
      const theirs = open >= 0 ? this.leads.get(this.leadRequests[open]!.mentionId) : undefined;
      if (theirs) {
        this.leads.set(lead.data.mentionId, theirs);
        return send(200, growthLeadResponseSchema.parse({ ...theirs, created: false }));
      }
      const n = ++this.seq;
      const made = { leadId: `lead_stand_in_${n}`, contactId: `con_stand_in_${n}`, url: `${this.origin}/leads/lead_stand_in_${n}`, created: true };
      this.leads.set(lead.data.mentionId, made);
      return send(200, growthLeadResponseSchema.parse(made));
    }
    if (door === "person") {
      const person = growthPersonLeadRequestSchema.safeParse(body);
      if (!person.success) return send(400, { error: "invalid_body" });
      const p = person.data;
      this.personRequests.push(p);
      // As Fennec: found by the address alone, blanks filled, a lead they have kept, an unsubscribe only ever set.
      const was = [...this.contacts.values()].find((c) => c.email.toLowerCase() === p.email);
      const id = was?.id ?? `con_stand_in_${++this.seq}`;
      this.put({
        id, email: p.email, firstName: was?.firstName ?? p.firstName, lastName: was?.lastName ?? p.lastName, company: was?.company ?? p.company,
        unsubscribedAt: was?.unsubscribedAt ?? (p.doNotMail ? new Date().toISOString() : null),
      });
      const had = this.leads.get(`person:${id}`);
      if (had) return send(200, growthLeadResponseSchema.parse({ ...had, created: false }));
      const made = { leadId: `lead_stand_in_${++this.seq}`, contactId: id, url: `${this.origin}/leads/lead_stand_in_${this.seq}`, created: true };
      this.leads.set(`person:${id}`, made);
      return send(200, growthLeadResponseSchema.parse(made));
    }
    if (door === "note") {
      const note = growthNoteRequestSchema.safeParse(body);
      if (!note.success) return send(400, { error: "invalid_body" });
      this.noteRequests.push(note.data);
      if (!this.contacts.has(note.data.contactId)) return send(404, { error: "contact_not_found" });
      const key = `${note.data.mentionId}:${note.data.contactId}`;
      const had = this.notes.get(key);
      if (had) return send(200, growthNoteResponseSchema.parse({ activityId: had, created: false }));
      const activityId = `act_stand_in_${++this.seq}`;
      this.notes.set(key, activityId);
      return send(200, growthNoteResponseSchema.parse({ activityId, created: true }));
    }
    const batch = growthTimelineBatchSchema.parse(body);
    const replay = this.batches.some((b) => b.batchId === batch.batchId);
    if (!replay) {
      this.batches.push(batch);
      for (const e of batch.events) {
        if (e.kind === "task") {
          if (this.contacts.has(e.contactId) && !this.tasks.has(e.taskRef)) this.tasks.set(e.taskRef, e);
          continue;
        }
        // A marketing score is a field: the newest wins, a clear empties it, an unknown contact is passed over.
        if (e.kind === "score") {
          const had = this.scores.get(e.contactId);
          if (this.contacts.has(e.contactId) && (!had || had.at < e.at)) this.scores.set(e.contactId, e);
          continue;
        }
        // Outreach's entries: one per ref, as Fennec writes them.
        const key = "ref" in e ? `outreach|${e.ref}` : e.kind === "visited" ? `visited|${e.contactId}|${e.day}` : e.kind === "signed_up" ? `signed_up|${e.signupId}` : e.kind === "downloaded" ? `download|${e.requestId}` : `${e.campaignId}|${e.contactId}|${e.kind}`;
        if (this.contacts.has(e.contactId) && !this.timeline.has(key)) this.timeline.set(key, e);
      }
    }
    return send(202, growthTimelineReceiptSchema.parse({ accepted: true, replay }));
  }

  private page(r: ReturnType<typeof growthContactsRequestSchema.parse>) {
    const now = this.stamp();
    if (r.ids?.length) {
      const found = r.ids.map((id) => this.contacts.get(id)).filter((c): c is GrowthContact => Boolean(c));
      return { contacts: found, next: r.cursor ?? null, more: false, horizon: now, asOf: now, ...(this.kinds ? { timelineKinds: this.kinds } : {}) };
    }
    const from = r.cursor ? Buffer.from(r.cursor, "base64url").toString("utf8").split("|") : null;
    const after = (c: GrowthContact) => !from || c.updatedAt > from[0]! || (c.updatedAt === from[0] && c.id > from[1]!);
    const sorted = [...this.contacts.values()].filter(after).sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? -1 : 1));
    const limit = Math.min(r.limit ?? GROWTH_CONTACTS_DEFAULT_PAGE, GROWTH_CONTACTS_MAX_PAGE);
    const page = sorted.slice(0, limit);
    const last = page.at(-1);
    return {
      contacts: page,
      next: last ? Buffer.from(`${last.updatedAt}|${last.id}`).toString("base64url") : (r.cursor ?? null),
      more: sorted.length > limit,
      horizon: this.lagMs ? new Date(Date.parse(now) - this.lagMs).toISOString() : now,
      asOf: now,
      ...(this.kinds ? { timelineKinds: this.kinds } : {}),
    };
  }

  private dealsPage(r: ReturnType<typeof growthDealsRequestSchema.parse>) {
    const now = this.stamp();
    const tail = {
      horizon: now,
      asOf: now,
      defaultCurrency: this.defaultCurrency,
      timeZone: this.timeZone,
      ...(this.pipelines ? { pipelines: this.pipelines } : {}),
      ...(this.leadStages ? { leadStages: this.leadStages } : {}),
    };
    if (r.ids?.length) return { deals: r.ids.map((id) => this.deals.get(id)).filter((d): d is GrowthDeal => Boolean(d)), next: r.cursor ?? null, more: false, ...tail };
    const from = r.cursor ? Buffer.from(r.cursor, "base64url").toString("utf8").split("|") : null;
    const after = (d: GrowthDeal) => !from || d.updatedAt > from[0]! || (d.updatedAt === from[0] && d.id > from[1]!);
    const sorted = [...this.deals.values()].filter(after).sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? -1 : 1));
    const limit = Math.min(r.limit ?? 200, GROWTH_DEALS_MAX_PAGE);
    const page = sorted.slice(0, limit);
    const last = page.at(-1);
    return { deals: page, next: last ? Buffer.from(`${last.updatedAt}|${last.id}`).toString("base64url") : (r.cursor ?? null), more: sorted.length > limit, ...tail };
  }

  private companiesPage(r: ReturnType<typeof growthCompaniesRequestSchema.parse>) {
    const now = this.stamp();
    if (r.ids?.length) return { companies: r.ids.map((id) => this.companies.get(id)).filter((c): c is GrowthCompany => Boolean(c)), next: r.cursor ?? null, more: false, horizon: now, asOf: now };
    const from = r.cursor ? Buffer.from(r.cursor, "base64url").toString("utf8").split("|") : null;
    const after = (c: GrowthCompany) => !from || c.updatedAt > from[0]! || (c.updatedAt === from[0] && c.id > from[1]!);
    const sorted = [...this.companies.values()].filter(after).sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? -1 : 1));
    const limit = Math.min(r.limit ?? 200, GROWTH_COMPANIES_MAX_PAGE);
    const page = sorted.slice(0, limit);
    const last = page.at(-1);
    return { companies: page, next: last ? Buffer.from(`${last.updatedAt}|${last.id}`).toString("base64url") : (r.cursor ?? null), more: sorted.length > limit, horizon: now, asOf: now };
  }

  private unsubscribe(r: GrowthUnsubscribeRequest) {
    this.unsubscribes.push(r);
    const found =
      (r.contactId ? this.contacts.get(r.contactId) : undefined) ?? [...this.contacts.values()].find((c) => r.email && c.email.toLowerCase() === r.email);
    if (!found) return { found: false, contactId: null, unsubscribedAt: null, changed: false };
    if (found.unsubscribedAt) {
      if (this.askedStops.has(found.id)) this.askedStops.get(found.id)!.push(r.at);
      return { found: true, contactId: found.id, unsubscribedAt: found.unsubscribedAt, changed: false };
    }
    this.askedStops.set(found.id, [r.at]);
    const set = this.put({ id: found.id, unsubscribedAt: new Date().toISOString() });
    return { found: true, contactId: found.id, unsubscribedAt: set.unsubscribedAt, changed: true };
  }

  /** As Fennec's `allowEmailForGrowth`: cleared only when Growth's own asks, none later than this one, hold the flag. */
  private allowEmail(r: GrowthAllowEmailRequest): GrowthAllowEmailResponse {
    this.allowRequests.push(r);
    const found = [...this.contacts.values()].find((c) => c.email.toLowerCase() === r.email);
    if (!found) return { state: "nobody" };
    if (!found.unsubscribedAt) return { state: "allowed" };
    const asks = this.askedStops.get(found.id);
    if (!asks || this.heldThere.has(found.id) || asks.some((at) => at > r.at)) return { state: "kept" };
    this.askedStops.delete(found.id);
    this.put({ id: found.id, unsubscribedAt: null });
    return { state: "allowed" };
  }
}
