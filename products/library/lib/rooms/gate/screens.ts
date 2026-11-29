/**
 * What a room's Gate tab draws (design §11.4): its steps in order with what each is set to,
 * the kinds the owner may add, who may decide an approval, the docs that can hold terms, every invitee's
 * progress through the gate (evaluated from one load, asking no source), the asks waiting on a decision,
 * and what each invitee did at each step. Reads only; ./manage.ts decides every change.
 */
import { and, asc, count, eq, isNull } from "drizzle-orm";
import type { FennecDeal } from "@codefox/shared/contracts/library-fennec.ts";
import { fennecPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { LOOKUP_WORDS, readDeal } from "@/lib/integrations/fennec/lookup";
import { invitees, roomItems, users, type OpensFor } from "@/lib/db/schema";
import { latestVersions } from "@/lib/rooms/publish";
import { roomFor, type RoomRow } from "@/lib/rooms/rooms";
import { candidates, type Candidate } from "@/lib/rooms/screens";
import type { Viewer } from "@/lib/spaces/access";
import { gateViews, liveSteps, loadRecords, prepareSteps, type Prepared } from "./engine";
import { waitingAsks } from "./manage";
import { STEPS, type AnyKind } from "./steps";
import type { AcceptTermsConfig, PreparedTerms } from "./steps/accept-terms";
import type { AnswerQuestionsConfig } from "./steps/answer-questions";
import type { DealDocumentConfig, PreparedDealDocument } from "./steps/deal-document";
import type { OwnerApprovalConfig, PreparedApprover } from "./steps/owner-approval";
import type { AcceptanceRow, AnswerRow, ApprovalRow, StepState, VerificationRow } from "./steps/step";
import type { VerifyEmailConfig } from "./steps/verify-email";
import type { CorsacSignConfig, PreparedDocuments } from "./steps/corsac-sign";
import { corsacCard } from "@/lib/integrations/corsac/summary";
import { NOT_CONNECTED_NOTICE, STARTER_TERMS } from "./words";

export interface KindChoice {
  kind: string;
  label: string;
  describe: string;
  title: string;
  opensFor: { default: OpensFor; choices: OpensFor[] };
  /** False for a kind not set up on this install: a step of it keeps everyone out. */
  connected: boolean;
  /** Why it is not offered here though it is built (no email for a code), or null. */
  blocked: string | null;
}

export interface StepCard {
  id: string;
  kind: string;
  /** The kind's name, or "Unknown" for one this build does not know. */
  label: string;
  title: string;
  opensFor: OpensFor;
  opensForChoices: OpensFor[];
  config: Record<string, unknown>;
  /** What it is set to, in a line. */
  summary: string;
  /** Why it keeps everyone out whatever they do, if it does. */
  warning: string | null;
  /** A newer version of its terms that is not published, if any. */
  newer: number | null;
  /** A document of its (Corsac's) will not be signed: the owner may send a new one. */
  resendable: boolean;
}

export interface PersonProgress {
  id: string;
  name: string;
  email: string;
  company: string | null;
  open: boolean;
  states: Array<{ stepId: string; state: StepState }>;
}

export interface PersonRecords {
  acceptances: AcceptanceRow[];
  verifications: VerificationRow[];
  answers: AnswerRow[];
  approvals: Array<ApprovalRow & { decidedByName: string | null }>;
}

export interface GateScreen {
  steps: StepCard[];
  kinds: KindChoice[];
  progress: PersonProgress[];
  records: Record<string, PersonRecords>;
  waiting: Array<{ id: string; name: string; email: string; note: string | null; askedAt: Date; step: string; approver: string; mine: boolean }>;
  gatedItems: number;
  docs: Candidate[];
  people: Array<{ id: string; name: string; email: string }>;
  /** The room's invitees, for a step that names one (Corsac's signatory). */
  invitees: Array<{ id: string; name: string; email: string }>;
  owner: { id: string; name: string };
  dealLinked: boolean;
  /** The room's Fennec deal, read for the deal-document step's form; null with no deal or no Fennec. */
  deal: GateDeal | null;
  /** Whether the viewer may decide asks: they manage the room (the person an ask names may too: `waiting[].mine`). */
  manage: boolean;
  viewerId: string;
}

/** A room's Fennec deal as the Gate tab needs it: its title and the paper kinds its pipeline lists, or why it could not be read. */
export type GateDeal = { title: string; documents: FennecDeal["documents"] } | { error: string };

/** The room's deal, read once for the tab (within the source budget); null with no deal or no Fennec. */
export async function gateDeal(room: Pick<RoomRow, "organisationId" | "fennecDealId">): Promise<GateDeal | null> {
  if (!room.fennecDealId || !fennecPeer()) return null;
  const got = await readDeal(room.organisationId, room.fennecDealId);
  if (!got.ok) return { error: LOOKUP_WORDS[got.why] };
  if (!got.answer.found) return { error: "Fennec has no such deal any more." };
  return { title: got.answer.deal.title, documents: got.answer.deal.documents };
}

/** The kinds the owner is offered, in order. */
export const kindChoices = (kinds: readonly AnyKind[] = STEPS): KindChoice[] =>
  kinds.map((k) => ({ kind: k.kind, label: k.label, describe: k.describe, title: k.title, opensFor: { default: k.opensFor.default, choices: [...k.opensFor.choices] }, connected: k.connected(), blocked: k.blocked?.() ?? null }));

/** The people who can decide an approval: active people who can see the room. */
export async function approverChoices(db: DbOrTx, room: RoomRow): Promise<Array<{ id: string; name: string; email: string }>> {
  const all = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.organisationId, room.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.name))
    .limit(500);
  const out = [];
  for (const u of all) if (await roomFor(db, { id: u.id, organisationId: room.organisationId, role: u.role }, room.id)) out.push({ id: u.id, name: u.name, email: u.email });
  return out;
}

function summarise(v: Prepared, people: Map<string, string>, deal: GateDeal | null = null): { summary: string; warning: string | null; resendable?: boolean } {
  if (!v.kind) return { summary: `A kind this Vulpes does not know (${v.step.kind}).`, warning: "While it is in the gate, gated items stay locked for everyone. Remove it." };
  if (v.config === null) return { summary: v.kind.describe, warning: "Its settings do not hold any more. Edit it, or remove it: until then gated items stay locked for everyone." };
  switch (v.kind.kind) {
    case "accept-terms": {
      const c = v.config as AcceptTermsConfig;
      const p = v.prepared as PreparedTerms;
      return {
        summary: `${p.ok ? p.title : "Terms"}, version ${c.version}. ${c.askAgain ? "A newer version you publish is accepted again." : "One acceptance stands whatever you publish later."}`,
        warning: !p.ok
          ? "The terms cannot be shown: their doc is in the trash, has left the room's sources, or that version may not leave Vulpes. Until it can, nobody gets past this step."
          : p.markdown.trim() === STARTER_TERMS.trim()
            ? // Ready-written legal terms go to a client only once someone here has read them (readiness L23).
              "These are the starter terms Vulpes wrote, and nobody here has changed them yet. Read them, and change what you need, before people accept them."
            : null,
      };
    }
    case "verify-email": {
      const c = v.config as VerifyEmailConfig;
      const listed = [...c.addresses, ...c.domains];
      const blocked = v.kind.blocked?.() ?? null;
      return {
        summary: listed.length ? `A code to an address at ${listed.join(", ")}.` : "A code to the address each person was invited at, or gave to open the link.",
        warning: blocked ? `${blocked} Until it is, nobody gets past this step and what opens after it stays locked.` : null,
      };
    }
    case "answer-questions": {
      const c = v.config as AnswerQuestionsConfig;
      const required = c.questions.filter((q) => q.required).length;
      return { summary: `${c.questions.length} question${c.questions.length === 1 ? "" : "s"}, ${required} required: ${c.questions.map((q) => q.label).join(" · ")}`, warning: null };
    }
    case "owner-approval": {
      const c = v.config as OwnerApprovalConfig;
      const p = v.prepared as PreparedApprover;
      const gone = c.approverId && !people.has(c.approverId);
      return { summary: `${p.name} decides${c.approverId ? "" : " (the room's owner)"}, and so can anyone who manages the room.`, warning: gone ? `${p.name} can no longer see this room, so is not told when someone asks. Choose someone else.` : null };
    }
    case "corsac-sign":
      return corsacCard(v.config as CorsacSignConfig, v.prepared as PreparedDocuments | null, v.step.opensFor, v.kind.connected());
    case "deal-document": {
      const c = v.config as DealDocumentConfig;
      const p = v.prepared as PreparedDealDocument | null;
      if (!v.kind.connected()) return { summary: v.kind.describe, warning: NOT_CONNECTED_NOTICE };
      if (!p?.dealId) return { summary: v.kind.describe, warning: "This room is not linked to a Fennec deal, so nobody gets past this step. Make the room from the deal's Rooms card in Fennec." };
      if (!c.kind) return { summary: v.kind.describe, warning: "Choose which of the deal's documents it follows: until then nobody gets past this step." };
      // What the gate last read of it, else the deal as this tab read it (before anyone has visited).
      const listed = deal && "documents" in deal ? deal.documents.find((d) => d.kind === c.kind) : undefined;
      const kind = p.doc ? { label: p.doc.kindLabel, signedStep: p.doc.signedStep, milestoneListed: p.doc.milestoneListed } : listed ? { label: listed.label, signedStep: listed.signedStep, milestoneListed: listed.signedStepListed } : null;
      const label = kind?.label ?? c.kind;
      const who = p.doc?.signatoryName ? ` ${p.doc.signatoryName} signs it.` : "";
      return {
        summary: kind && !kind.milestoneListed
          ? `The deal's ${label}, as its paper stands in Fennec: the deal's pipeline has no ${kind.signedStep} step, so a milestone marked by hand does not count.${who}`
          : `The deal's ${label}, signed however Fennec recorded it: its paper signed, or its signed step marked on the deal.${who}`,
        warning: (kind && !kind.label) || (deal && "documents" in deal && !listed) ? `The deal's pipeline no longer lists "${c.kind}" in Fennec.` : null,
      };
    }
    default:
      return { summary: v.kind.describe, warning: v.kind.connected() ? null : NOT_CONNECTED_NOTICE };
  }
}

export async function gateScreen(db: DbOrTx, viewer: Viewer, room: RoomRow, manage: boolean, kinds: readonly AnyKind[] = STEPS): Promise<GateScreen> {
  const live = await db
    .select({ id: invitees.id, name: invitees.name, email: invitees.email, company: invitees.company })
    .from(invitees)
    .where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), isNull(invitees.revokedAt)))
    .orderBy(asc(invitees.createdAt));
  const views = await gateViews(db, room, live.map((i) => i.id), { kinds });
  const steps = await liveSteps(db, room);
  const prepared = await prepareSteps(db, room, steps, kinds);
  const people = await approverChoices(db, room);
  const known = new Map(people.map((p) => [p.id, p.name]));
  const termsPages = prepared.flatMap((p) => (p.kind?.kind === "accept-terms" && p.config ? [(p.config as AcceptTermsConfig).pageId] : []));
  const latest = await latestVersions(db, room.organisationId, termsPages);
  const [owner] = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, room.organisationId), eq(users.id, room.ownerId)));

  const deal = manage ? await gateDeal(room) : null;
  const cards: StepCard[] = prepared.map((p) => {
    const { summary, warning, resendable = false } = summarise(p, known, deal);
    const terms = p.kind?.kind === "accept-terms" && p.config ? (p.config as AcceptTermsConfig) : null;
    const newest = terms ? (latest.get(terms.pageId)?.number ?? null) : null;
    return {
      id: p.step.id,
      kind: p.step.kind,
      label: p.kind?.label ?? "Unknown",
      title: p.title,
      opensFor: p.step.opensFor,
      opensForChoices: p.kind ? [...p.kind.opensFor.choices] : [p.step.opensFor],
      config: p.step.config,
      summary,
      warning,
      newer: terms && newest && newest > terms.version ? newest : null,
      resendable,
    };
  });

  const records = await loadRecords(db, steps.map((s) => s.id), live.map((i) => i.id));
  const deciders = new Map((await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.organisationId, room.organisationId))).map((u) => [u.id, u.name]));
  const byPerson: Record<string, PersonRecords> = {};
  for (const i of live)
    byPerson[i.id] = {
      acceptances: records.acceptances.filter((r) => r.inviteeId === i.id).sort((a, b) => +b.acceptedAt - +a.acceptedAt),
      verifications: records.verifications.filter((r) => r.inviteeId === i.id).sort((a, b) => +b.verifiedAt - +a.verifiedAt),
      answers: records.answers.filter((r) => r.inviteeId === i.id).sort((a, b) => +b.answeredAt - +a.answeredAt),
      approvals: records.approvals.filter((r) => r.inviteeId === i.id).sort((a, b) => +b.askedAt - +a.askedAt).map((r) => ({ ...r, decidedByName: r.decidedBy ? (deciders.get(r.decidedBy) ?? null) : null })),
    };

  const titles = new Map(cards.map((c) => [c.id, c.title]));
  const waiting = (await waitingAsks(db, room)).map((w) => ({
    id: w.ask.id,
    name: w.name,
    email: w.email,
    note: w.ask.note,
    askedAt: w.ask.askedAt,
    step: titles.get(w.ask.stepId) ?? "Ask to be let in",
    approver: deciders.get(w.ask.approverId) ?? "the room's owner",
    mine: w.ask.approverId === viewer.id,
  }));
  const [gated] = await db.select({ n: count() }).from(roomItems).where(and(eq(roomItems.roomId, room.id), eq(roomItems.gated, true), isNull(roomItems.removedAt)));

  return {
    steps: cards,
    kinds: kindChoices(kinds),
    progress: live.map((i) => {
      const v = views.get(i.id)!;
      return { id: i.id, name: i.name, email: i.email, company: i.company, open: v.open, states: v.steps.map((s) => ({ stepId: s.step.id, state: s.state })) };
    }),
    records: byPerson,
    waiting,
    gatedItems: gated?.n ?? 0,
    docs: manage ? (await candidates(db, viewer, room)).filter((c) => c.kind === "doc") : [],
    people,
    invitees: live.map((i) => ({ id: i.id, name: i.name, email: i.email })),
    owner: owner ?? { id: room.ownerId, name: "the room's owner" },
    dealLinked: !!room.fennecDealId,
    deal,
    manage,
    viewerId: viewer.id,
  };
}
