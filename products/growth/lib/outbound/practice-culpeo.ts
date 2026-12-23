import {
  WHATSAPP_US_MARKETING_WORDS,
  culpeoWhatsAppEventSchema,
  growthHandoverSchema,
  growthSupportRequestSchema,
  growthWhatsAppSendSchema,
  type CulpeoWhatsAppEvent,
  type GrowthWhatsAppTemplate,
} from "@codefox/shared/contracts/growth-culpeo.ts";
import { conversationHandOver, conversationOpenWith, whatsAppSend, whatsAppTemplates } from "@codefox/shared/suite/growth-messages.ts";
import { culpeoPeer, env, type Env } from "@/lib/config/env";
import { practiceDoor, type PracticeAnswer } from "@/lib/practice-door";

/**
 * The practice Culpeo (`CULPEO_FAKE_DIR`, the preview and the demo), answered inside Growth's own process from a
 * folder: no key, no network. It asks Growth "still on?" before each try, as Culpeo does, and its reports go through
 * `culpeoEvent`, the real door's handler. A box with a real link refuses the switch (`lib/config/env.ts`). A step it
 * holds is marked (`outcome.practice`), so with the switch off it never waits on a real Culpeo.
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export const PRACTICE_CULPEO_ORIGIN = "https://practice-culpeo.invalid";

export type PracticeReportKind = "delivered" | "wrote" | "failed" | "opted_out" | "read";

export interface PracticeCulpeoPerson {
  number: boolean;
  /** Meta delivers no marketing template to a United States number. */
  us?: boolean;
  reports?: Array<{ kind: PracticeReportKind; afterMinutes: number; code?: string }>;
}

export interface PracticeDelivery {
  deliveryId: string;
  fennecContactId: string;
  template: GrowthWhatsAppTemplate;
  variables: string[];
  queuedAt: string;
  state: "waiting" | "sent" | "cancelled" | "dead";
  sentAt: string | null;
  reported: number;
}

export interface PracticeCulpeoBook {
  /** By Growth's reference (the step's try). */
  deliveries: Record<string, PracticeDelivery>;
}

const read = <T,>(dir: string, name: string, empty: T): T => {
  const file = join(dir, name);
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as T) : empty;
};
const write = (dir: string, name: string, value: unknown): void => {
  fs().mkdirSync(dir, { recursive: true });
  const part = join(dir, `${name}.${process.pid}.part`);
  fs().writeFileSync(part, JSON.stringify(value));
  fs().renameSync(part, join(dir, name));
};

export interface PracticeHandover {
  conversationId: string;
  email: string | null;
  at: string;
}
export const readPracticeHandovers = (dir: string): Record<string, PracticeHandover> => read(dir, "handovers.json", {});
export const readPracticeTalking = (dir: string): Record<string, string> => read(dir, "talking.json", {});
export const writePracticeTalking = (dir: string, talking: Record<string, string>): void => write(dir, "talking.json", talking);

export const readPracticeCulpeoBook = (dir: string): PracticeCulpeoBook => ({ deliveries: {}, ...read<Partial<PracticeCulpeoBook>>(dir, "book.json", {}) });
export const writePracticeCulpeoBook = (dir: string, book: PracticeCulpeoBook): void => write(dir, "book.json", book);
export const readPracticeCulpeoPeople = (dir: string): Record<string, PracticeCulpeoPerson> => read(dir, "people.json", {});
export const writePracticeCulpeoPeople = (dir: string, people: Record<string, PracticeCulpeoPerson>): void => write(dir, "people.json", people);
export const readPracticeTemplates = (dir: string): Array<GrowthWhatsAppTemplate & { status: string }> => read(dir, "templates.json", []);
export const writePracticeTemplates = (dir: string, templates: Array<GrowthWhatsAppTemplate & { status: string }>): void => write(dir, "templates.json", templates);

export function practiceCulpeoAnswer(dir: string, message: string, body: unknown, now: Date = new Date()): PracticeAnswer {
  if (message === whatsAppTemplates.name) return { status: 200, body: { ok: true, templates: readPracticeTemplates(dir).filter((t) => t.status === "APPROVED") } };
  if (message === conversationHandOver.name) {
    const h = growthHandoverSchema.safeParse(body);
    if (!h.success) return { status: 400, body: { error: "invalid_body" } };
    const handovers = readPracticeHandovers(dir);
    const had = handovers[h.data.mentionId];
    const kept = had ?? { conversationId: `cnv_practice_${Object.keys(handovers).length + 1}`, email: h.data.email, at: now.toISOString() };
    if (!had) write(dir, "handovers.json", { ...handovers, [h.data.mentionId]: kept });
    return { status: 200, body: { ok: true, conversationId: kept.conversationId, url: `${PRACTICE_CULPEO_ORIGIN}/inbox?conversation=${kept.conversationId}`, inbox: "Support", created: !had } };
  }
  if (message === conversationOpenWith.name) {
    const q = growthSupportRequestSchema.safeParse(body);
    if (!q.success) return { status: 400, body: { error: "invalid_body" } };
    const since = [readPracticeTalking(dir)[q.data.email], ...Object.values(readPracticeHandovers(dir)).filter((h) => h.email === q.data.email).map((h) => h.at)].filter(Boolean).sort()[0];
    return { status: 200, body: { open: since !== undefined, since: since ?? null } };
  }
  if (message !== whatsAppSend.name) return { status: 404, body: { error: "unknown_message" } };
  const r = growthWhatsAppSendSchema.safeParse(body);
  if (!r.success) return { status: 400, body: { error: "invalid_body" } };
  const book = readPracticeCulpeoBook(dir);
  const had = book.deliveries[r.data.ref];
  if (had) return { status: 200, body: { ok: true, deliveryId: had.deliveryId, replay: true, delivery: had.state } };
  const person = readPracticeCulpeoPeople(dir)[r.data.fennecContactId];
  if (!person?.number) return { status: 200, body: { ok: false, reason: "no_number", words: "Fennec has no WhatsApp number for this person, so Culpeo cannot send to them." } };
  if (!readPracticeTemplates(dir).some((t) => t.status === "APPROVED" && t.name === r.data.template.name && t.language === r.data.template.language)) {
    return { status: 200, body: { ok: false, reason: "not_approved", words: `${r.data.template.name} is not an approved template of Culpeo's WhatsApp account.` } };
  }
  if (person.us && r.data.template.category === "MARKETING") return { status: 200, body: { ok: false, reason: "us_marketing", words: WHATSAPP_US_MARKETING_WORDS } };
  const delivery: PracticeDelivery = { deliveryId: `wad_practice_${Object.keys(book.deliveries).length + 1}`, fennecContactId: r.data.fennecContactId, template: r.data.template, variables: r.data.variables, queuedAt: now.toISOString(), state: "waiting", sentAt: null, reported: 0 };
  book.deliveries[r.data.ref] = delivery;
  writePracticeCulpeoBook(dir, book);
  return { status: 200, body: { ok: true, deliveryId: delivery.deliveryId, replay: false } };
}

/**
 * Its clock is the pass's (`at`), so a pass run for an earlier hour (the seed's) keeps the practice Culpeo on that
 * hour.
 */
export const practiceCulpeoFetch = (dir: string, at?: Date): typeof fetch => practiceDoor(PRACTICE_CULPEO_ORIGIN, "Culpeo", (message, data) => practiceCulpeoAnswer(dir, message, data, at ?? new Date()));

export function culpeoLink(e: Env = env()): { origin: string; secret: string; practice: string | null } | null {
  if (e.CULPEO_FAKE_DIR) return { origin: PRACTICE_CULPEO_ORIGIN, secret: "practice-culpeo-signs-nothing-that-leaves", practice: e.CULPEO_FAKE_DIR };
  const peer = culpeoPeer(e);
  return peer ? { ...peer, practice: null } : null;
}

/** Taken at the next pass, as Culpeo's worker takes them from its queue. */
export function practiceQueued(dir: string, now: Date): Array<{ ref: string; delivery: PracticeDelivery }> {
  return Object.entries(readPracticeCulpeoBook(dir).deliveries)
    .filter(([, d]) => d.state === "waiting" && new Date(d.queuedAt) < now)
    .map(([ref, delivery]) => ({ ref, delivery }));
}

export function practiceTried(dir: string, ref: string, went: boolean, at: Date): void {
  const book = readPracticeCulpeoBook(dir);
  const d = book.deliveries[ref];
  if (!d || d.state !== "waiting") return;
  Object.assign(d, went ? { state: "sent", sentAt: at.toISOString() } : { state: "cancelled" });
  writePracticeCulpeoBook(dir, book);
}

export function practiceReportsDue(dir: string, now: Date): Array<{ ref: string; event: CulpeoWhatsAppEvent; at: Date }> {
  const people = readPracticeCulpeoPeople(dir);
  const out: Array<{ ref: string; event: CulpeoWhatsAppEvent; at: Date }> = [];
  for (const [ref, d] of Object.entries(readPracticeCulpeoBook(dir).deliveries)) {
    if (d.state !== "sent" || !d.sentAt) continue;
    for (const [i, r] of (people[d.fennecContactId]?.reports ?? []).entries()) {
      if (i < d.reported) continue;
      const at = new Date(new Date(d.sentAt).getTime() + r.afterMinutes * 60_000);
      if (at > now) break;
      const event = culpeoWhatsAppEventSchema.parse({ key: `${d.deliveryId}:${i}`, kind: r.kind, ref, fennecContactId: d.fennecContactId, code: r.code ?? null, template: null, at: at.toISOString() });
      out.push({ ref, event, at });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export function practiceReported(dir: string, ref: string): void {
  const book = readPracticeCulpeoBook(dir);
  const d = book.deliveries[ref];
  if (!d) return;
  d.reported += 1;
  writePracticeCulpeoBook(dir, book);
}
