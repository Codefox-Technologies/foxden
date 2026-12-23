import { createHash } from "node:crypto";
import { and, asc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import {
  LIBRARY_PLACE_MAX_COMPANIES,
  LIBRARY_UPCOMING_MAX_MEETINGS,
  type FennecBrandKitAnswer,
  type FennecDealAnswer,
  type FennecDealDocumentAnswer,
  type FennecPlacementAnswer,
  type FennecUpcomingAnswer,
  type LibraryLookup,
} from "@codefox/shared/contracts/library-fennec.ts";
import type { OutsiderDeliveryAnswer } from "@codefox/shared/contracts/outsider-delivery.ts";
import { normalizeEmail } from "@/common/normalize";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, companies, contacts, deals, pipelineStages, users } from "@/db/schema";
import { PLANNED_MEETING_SOURCES } from "@/modules/activities/sources";
import { listDealContacts, openDealForContact } from "@/modules/deals/contacts";
import { dealSteps } from "@/modules/milestones/pipeline-steps";
import { paperSteps } from "@/modules/milestones/steps";
import { dealPaperKinds } from "@/modules/paper/kinds";
import { dealDocumentState } from "@/modules/paper/read";
import { decideOutsiderDelivery } from "./delivery";

/**
 * Each answer reads only what the room needs, and nothing confidential: a deal's people as suggested
 * invitees, never its money or its notes.
 */

const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(" ").trim();

async function answerDeal(db: DbOrTx, dealId: string): Promise<FennecDealAnswer> {
  const [row] = await db
    .select({ deal: deals, stage: pipelineStages.name, company: { id: companies.id, name: companies.name }, owner: { name: users.name, email: users.email } })
    .from(deals)
    .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(eq(deals.id, dealId))
    .limit(1);
  if (!row) return { found: false };
  const [main] = await db
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.normalizedEmail, title: contacts.jobTitle })
    .from(contacts)
    .where(eq(contacts.id, row.deal.contactId))
    .limit(1);
  const extra = await listDealContacts(db, dealId);
  const people = [
    ...(main ? [{ id: main.id, name: fullName(main.firstName, main.lastName) || main.email || "?", email: main.email, title: main.title, primary: true }] : []),
    ...extra
      .filter((c) => c.contactId !== main?.id)
      .map((c) => ({ id: c.contactId, name: fullName(c.firstName, c.lastName) || c.email || "?", email: c.email?.trim().toLowerCase() || null, title: c.jobTitle, primary: false })),
  ];
  const [kinds, steps] = await Promise.all([dealPaperKinds(db, dealId), dealSteps(db, dealId)]);
  const listed = new Set(steps.map((s) => s.key));
  return {
    found: true,
    deal: {
      id: row.deal.id,
      title: row.deal.title,
      status: row.deal.status,
      stage: row.stage ?? null,
      wonAt: row.deal.status === "won" && row.deal.wonAt ? row.deal.wonAt.toISOString() : null,
      url: `${env().APP_ORIGIN.replace(/\/+$/, "")}/deals/${encodeURIComponent(row.deal.id)}`,
      company: row.company?.id ? { id: row.company.id, name: row.company.name } : null,
      owner: row.owner?.name ? { name: row.owner.name, email: row.owner.email } : null,
      // An address Fennec holds that is not one is no invitee.
      contacts: people.slice(0, 100).map((p) => ({ ...p, email: p.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email) ? p.email : null })),
      documents: kinds
        .filter((k) => k.active)
        .slice(0, 50)
        .map((k) => ({ kind: k.key, label: k.label, signedStep: paperSteps(k.key).signed, signedStepListed: listed.has(paperSteps(k.key).signed) })),
    },
  };
}

async function answerDealDocument(db: DbOrTx, dealId: string, kind: string): Promise<FennecDealDocumentAnswer> {
  const document = await dealDocumentState(db, dealId, kind);
  return document ? { found: true, document } : { found: false };
}

const HEX = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i;
const DATA_IMAGE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/;

/** A colour as `#rrggbb`, or null. */
function hex(value: unknown): string | null {
  if (typeof value !== "string" || !HEX.test(value.trim())) return null;
  const v = value.trim().toLowerCase();
  return v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v;
}

/**
 * The logo is one Fennec already holds as an image, never a logo service's link: those may be shown in a
 * browser, never fetched on a server.
 */
async function answerBrandKit(db: DbOrTx, companyId: string): Promise<FennecBrandKitAnswer> {
  const [row] = await db.select({ id: companies.id, name: companies.name, kit: companies.brandKit }).from(companies).where(eq(companies.id, companyId)).limit(1);
  if (!row) return { found: false };
  const kit = (row.kit ?? {}) as { colors?: { primary?: unknown }; logo?: { mark?: unknown; data?: unknown } };
  const image = [kit.logo?.mark, kit.logo?.data].find((v): v is string => typeof v === "string" && DATA_IMAGE.test(v));
  const m = image ? DATA_IMAGE.exec(image) : null;
  const logo =
    m && m[2]!.length <= 400_000
      ? { contentType: m[1] as "image/png" | "image/jpeg" | "image/webp", base64: m[2]!, sha256: createHash("sha256").update(Buffer.from(m[2]!, "base64")).digest("hex") }
      : null;
  return { found: true, company: { id: row.id, name: row.name }, accent: hex(kit.colors?.primary), logo };
}

/**
 * The companies Fennec files these outside people under, each with the open deal a call with them goes on,
 * by the rule Fennec's capture uses for a meeting (`openDealForContact`). Matched by normalised address,
 * or by contact id for a phone call. Nothing about a contact is sent back: who they are stays here.
 */
async function answerPlacement(db: DbOrTx, emails: string[], contactIds: string[] = []): Promise<FennecPlacementAnswer> {
  const wanted = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => !!e))];
  const ids = [...new Set(contactIds)];
  if (!wanted.length && !ids.length) return { companies: [] };
  const matched = await db
    .select({ id: contacts.id, companyId: contacts.companyId, companyName: companies.name })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, contacts.companyId))
    .where(or(wanted.length ? inArray(contacts.normalizedEmail, wanted) : undefined, ids.length ? inArray(contacts.id, ids) : undefined))
    .orderBy(contacts.createdAt, contacts.id);
  const out: FennecPlacementAnswer["companies"] = [];
  for (const c of matched) {
    if (!c.companyId) continue;
    let entry = out.find((e) => e.id === c.companyId);
    if (!entry) {
      if (out.length >= LIBRARY_PLACE_MAX_COMPANIES) continue;
      entry = { id: c.companyId, name: c.companyName, deal: null };
      out.push(entry);
    }
    if (entry.deal) continue;
    const open = await openDealForContact(db, c.id);
    if (!open) continue;
    const [deal] = await db.select({ id: deals.id, title: deals.title, stage: pipelineStages.name }).from(deals).leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId)).where(eq(deals.id, open.id)).limit(1);
    if (deal) entry.deal = { id: deal.id, title: deal.title.slice(0, 300), stage: deal.stage ?? null };
  }
  return { companies: out };
}

/** Without the "Meeting" the sync puts before its subject. */
const inviteSubject = (title: string) => title.replace(/^Meeting\s*[\u2013\u2014-]\s*/, "").trim().slice(0, 300);

/**
 * Synced invites and Arctic bookings starting inside the window, soonest first, one entry per invite and
 * company, with the addresses of that company's people on it and nothing else about them. A booking stands
 * in its invite's place. The id is the invite's own, hashed, so a moved invite keeps it.
 */
async function answerUpcoming(db: DbOrTx, companyIds: string[], from: Date, to: Date): Promise<FennecUpcomingAnswer> {
  const rows = await db
    .select({ id: activities.id, title: activities.title, at: activities.occurredAt, payload: activities.payload, companyId: contacts.companyId, email: contacts.normalizedEmail })
    .from(activities)
    .innerJoin(contacts, eq(contacts.id, activities.contactId))
    .where(
      and(
        eq(activities.kind, "meeting"),
        gte(activities.occurredAt, from),
        lt(activities.occurredAt, to),
        inArray(contacts.companyId, companyIds),
        inArray(sql<string>`${activities.payload}->>'source'`, [...PLANNED_MEETING_SOURCES]),
      ),
    )
    .orderBy(asc(activities.occurredAt), asc(activities.id));
  const out: FennecUpcomingAnswer["meetings"] = [];
  for (const r of rows) {
    if (!r.companyId) continue;
    const p = (r.payload ?? {}) as { source?: unknown; eventId?: unknown; bookingId?: unknown; end?: unknown };
    const own = p.eventId ?? p.bookingId;
    const event = typeof own === "string" && own ? `${String(p.source)}:${own}` : r.id;
    const id = `evt-${createHash("sha256").update(event).digest("hex").slice(0, 32)}`;
    let entry = out.find((m) => m.id === id && m.companyId === r.companyId);
    if (!entry) {
      if (out.length >= LIBRARY_UPCOMING_MAX_MEETINGS) continue;
      const end = typeof p.end === "string" && !Number.isNaN(Date.parse(p.end)) ? new Date(p.end).toISOString() : null;
      entry = { id, companyId: r.companyId, start: r.at.toISOString(), end, title: inviteSubject(r.title), people: [] };
      out.push(entry);
    }
    const email = r.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email) ? r.email : null;
    if (email && !entry.people.includes(email) && entry.people.length < 50) entry.people.push(email);
  }
  return { meetings: out };
}

type LookupAnswer = FennecDealAnswer | FennecDealDocumentAnswer | FennecBrandKitAnswer | OutsiderDeliveryAnswer | FennecPlacementAnswer | FennecUpcomingAnswer;

export async function answerLookup(db: DbOrTx, lookup: LibraryLookup): Promise<LookupAnswer> {
  switch (lookup.type) {
    case "library.deal.read":
      return answerDeal(db, lookup.dealId);
    case "library.deal-document.read":
      return answerDealDocument(db, lookup.dealId, lookup.kind);
    case "library.company.brand-kit":
      return answerBrandKit(db, lookup.companyId);
    case "library.outsider.delivery":
      return decideOutsiderDelivery(db, lookup.delivery);
    case "library.contacts.place":
      return answerPlacement(db, lookup.emails, lookup.contactIds);
    case "library.meetings.upcoming":
      return answerUpcoming(db, lookup.companyIds, new Date(lookup.from), new Date(lookup.to));
  }
}
