import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format/index.ts";
import type { DbOrTx } from "@/lib/db/client";
import { activityOverflow, contactActivity, type ActivityKind } from "@/lib/db/schema";
import type { IconName } from "@/packages/brand/react/icons";
import { namesOf } from "../names";
import { KIND_ICONS } from "./kinds";

export interface ActivityLine {
  id: number;
  at: Date;
  kind: ActivityKind;
  icon: IconName;
  words: string;
  href: string | null;
  /** False for a joined browser's earlier visits: they give points and start nothing. */
  live: boolean;
  object: { kind: "campaign" | "form" | "guide" | "topic" | "site" | "sequence"; id: string; name: string | null } | null;
}

export interface ActivityPage {
  lines: ActivityLine[];
  more: boolean;
  overflow: Array<{ day: string; n: number }>;
}

export const HISTORY_LIMITS = { page: 50, max: 200 } as const;

type Row = typeof contactActivity.$inferSelect;

const OBJECT_OF: Partial<Record<ActivityKind, "campaign" | "form" | "guide" | "topic" | "site" | "sequence">> = {
  outreach_reply: "sequence",
  outreach_click: "sequence",
  email_open: "campaign",
  email_click: "campaign",
  signup: "form",
  guide: "guide",
  unsubscribed: "topic",
  page_view: "site",
  site_event: "site",
};
const objectKind = (r: Pick<Row, "kind" | "signupId" | "guideRequestId">) => (r.kind === "form_answer" ? (r.guideRequestId ? "guide" : "form") : OBJECT_OF[r.kind]);

const HREF: Record<"campaign" | "form" | "guide" | "topic" | "site" | "sequence", (id: string) => string> = {
  sequence: (id) => `/outreach/${id}`,
  campaign: (id) => `/campaigns/${id}`,
  form: (id) => `/forms/${id}`,
  guide: (id) => `/guides/${id}`,
  topic: () => "/topics",
  site: (id) => `/settings/tracking/${id}`,
};

export function activityWords(r: Pick<Row, "kind" | "objectId" | "key" | "value" | "detail" | "signupId" | "guideRequestId">, names: Readonly<Record<string, string | undefined>>): string {
  const of = (generic: string) => (r.objectId ? (names[r.objectId] ?? generic) : generic);
  switch (r.kind) {
    case "email_open": {
      const journey = typeof r.detail.journey_id === "string" ? names[r.detail.journey_id] : undefined;
      return `Opened ${of("an email")}${journey ? ` (from the journey ${journey})` : ""}`;
    }
    case "email_click":
      return `Clicked ${r.value ?? "a link"} in ${of("an email")}`;
    case "signup":
      return `Signed up on ${of("a form")}`;
    case "form_answer": {
      const field = (r.objectId ? names[`${r.objectId}:${r.key}`] : undefined) ?? r.key ?? "a question";
      return `Answered "${field}" with ${r.value ?? "something"} on ${of(r.guideRequestId ? "a guide" : "a form")}`;
    }
    case "guide":
      return r.value === "downloaded" ? `Downloaded ${of("a guide")}` : `Asked for ${of("a guide")}`;
    case "survey_answer":
      return `Answered ${of("a survey")} with a ${r.value ?? "middle"} score`;
    case "unsubscribed":
      return `Unsubscribed from ${of("a topic")}`;
    case "page_view":
      return `Viewed ${r.value ?? "a page"} on ${r.key ?? of("your website")}`;
    case "site_event":
      return `Did ${r.key ?? "something"}${r.value ? ` (${r.value})` : ""} on ${of("your website")}`;
    case "points":
      return r.value ? `Points added: ${r.value}` : "Points added";
    case "outreach_reply":
      return `Replied to ${of("an outreach sequence")}${r.value ? ` (${r.value.replace(/_/g, " ")})` : ""}`;
    case "outreach_click":
      return `Clicked ${r.value ?? "a link"} in ${of("an outreach sequence")}`;
  }
}

export async function contactActivityPage(dbx: DbOrTx, contactId: string, opts: { kinds?: readonly ActivityKind[]; before?: number | null; limit?: number } = {}): Promise<ActivityPage> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? HISTORY_LIMITS.page)), HISTORY_LIMITS.max);
  const where = and(
    eq(contactActivity.contactId, contactId),
    opts.kinds?.length ? inArray(contactActivity.kind, [...opts.kinds]) : undefined,
    opts.before ? lt(contactActivity.id, opts.before) : undefined,
  );
  const [rows, overflow] = await Promise.all([
    dbx.select().from(contactActivity).where(where).orderBy(desc(contactActivity.at), desc(contactActivity.id)).limit(limit + 1),
    dbx
      .select({ day: sql<string>`${activityOverflow.day}::text`, n: activityOverflow.n })
      .from(activityOverflow)
      .where(eq(activityOverflow.contactId, contactId))
      .orderBy(desc(activityOverflow.day))
      .limit(30),
  ]);
  const page = rows.slice(0, limit);
  const refs: Record<string, string[]> = {};
  for (const r of page) {
    const k = objectKind(r);
    if (k && r.objectId) (refs[k] ??= []).push(r.objectId);
    if (typeof r.detail.journey_id === "string") (refs.journey ??= []).push(r.detail.journey_id);
  }
  const names = await namesOf(dbx, refs);
  return {
    lines: page.map((r) => {
      const k = objectKind(r);
      return {
        id: r.id,
        at: r.at,
        kind: r.kind,
        icon: KIND_ICONS[r.kind],
        words: activityWords(r, names),
        href: k && r.objectId ? HREF[k](r.objectId) : null,
        live: r.live,
        object: k && r.objectId ? { kind: k, id: r.objectId, name: names[r.objectId] ?? null } : null,
      };
    }),
    more: rows.length > limit,
    overflow,
  };
}

export const overflowWords = (n: number, day: string): string =>
  `${n.toLocaleString("en-GB")} more ${n === 1 ? "thing they did" : "things they did"} on ${formatDate(`${day}T12:00:00Z`, { timeZone: "UTC" })} ${n === 1 ? "was" : "were"} not kept.`;
