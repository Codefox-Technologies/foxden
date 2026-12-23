import { asc, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { carriesPeople, type PostMessage } from "@/lib/destinations/messages";
import { queuePost } from "@/lib/destinations/posts";
import { personWords, type PostedPerson } from "@/lib/feedback/posts";
import { enqueueJob } from "@/lib/jobs/service";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { POSTS_REFUSE } from "./words";

/**
 * A sign-up queues, in its own transaction, one run for each destination for its minute, so a destination gets at
 * most one sign-up post a minute. A post names people unless the form leaves them out; on a form that asks people to
 * confirm, only once they have.
 */

const MINUTE_MS = 60_000;
export const SIGNUP_POST_FORMS = 10;

const minuteOf = (at: Date): number => Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;

export async function readPostDestinations(dbx: DbOrTx, raw: unknown): Promise<Refused | string[]> {
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) return { error: POST_DESTINATIONS_REFUSE };
  const ids = [...new Set(raw as string[])];
  if (ids.length === 0) return [];
  if (ids.length > 10) return { error: POST_DESTINATIONS_REFUSE };
  const found = await dbx.select({ id: destinations.id }).from(destinations).where(inArray(destinations.id, ids));
  return found.length === ids.length ? ids : { error: POST_DESTINATIONS_REFUSE };
}

export async function postDestinationChoices(dbx: DbOrTx): Promise<Array<{ id: string; name: string; kind: string; service: string }>> {
  const rows = await dbx.select({ id: destinations.id, name: destinations.name, kind: destinations.kind, state: destinations.state }).from(destinations).orderBy(asc(destinations.name), asc(destinations.id));
  const KIND: Record<string, string> = { slack: "Slack", teams: "Teams", webhook: "Webhook" };
  return rows.map((r) => ({ id: r.id, name: r.name, service: r.kind, kind: `${KIND[r.kind] ?? r.kind}${r.state === "off" ? ", off: nothing posts until it is on" : r.state === "failing" ? ", not reaching" : ""}` }));
}

/**
 * A widening (a destination added, or people carried again) is a manager's, and a tool's is refused while the hold is
 * on, with `held`, the sentence naming the screen. A change that narrows never is.
 */
export async function postsWidenRefused(dbx: DbOrTx, by: User, via: Via, widens: boolean, held: string): Promise<Refused | null> {
  if (!widens) return null;
  if (!canManage(by)) return { error: POSTS_REFUSE.manage };
  return (await mustAsk(dbx, by, via)) ? { error: held } : null;
}

export const addsDestination = (before: readonly string[], after: readonly string[]): boolean => after.some((id) => !before.includes(id));

export const POST_DESTINATIONS_REFUSE =
  "Choose where it posts from your destinations (list_destinations), at most 10: Slack, Teams or a webhook a manager added on Settings, Connections.";

export async function queueSignupPosts(tx: DbOrTx, form: { signupDestinationIds: readonly string[] }, now: Date): Promise<void> {
  const minute = minuteOf(now);
  for (const destinationId of new Set(form.signupDestinationIds)) {
    await enqueueJob(tx, "forms.signup_posts", { destinationId, from: new Date(minute).toISOString() }, { idempotencyKey: `forms.signup_posts:${destinationId}:${minute}`, runAt: new Date(minute + MINUTE_MS) });
  }
}

export const SIGNUP_POST_PEOPLE = 5;

/** On a form that asks people to confirm, who signed up is named only once they have. */
export function signupLines(rows: ReadonlyArray<{ name: string; minute: number; today: number; people?: readonly PostedPerson[] }>): string[] {
  const lines = rows.slice(0, SIGNUP_POST_FORMS).map((r) => {
    const said = `${r.minute === 1 ? "Someone" : `${r.minute} people`} signed up on ${r.name} (${r.today} today)`;
    const people = r.people ?? [];
    if (!people.length) return `${said}.`;
    const named = people.slice(0, SIGNUP_POST_PEOPLE).map(personWords);
    const rest = r.minute - named.length;
    return `${said}: ${named.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}.`;
  });
  const more = rows.slice(SIGNUP_POST_FORMS);
  if (more.length) lines.push(`${more.reduce((n, r) => n + r.minute, 0)} more on ${more.length} other ${more.length === 1 ? "form" : "forms"}.`);
  return lines;
}

export async function runSignupPosts(db: Db, payload: Record<string, unknown>): Promise<void> {
  const destinationId = String(payload.destinationId ?? "");
  const from = new Date(String(payload.from ?? ""));
  if (!destinationId || Number.isNaN(from.getTime())) return;
  const to = new Date(from.getTime() + MINUTE_MS);
  const day = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const rows = (await db.execute(sql`
    SELECT f.id, f.name, f.leave_out_people AS "leaveOut",
      count(*) FILTER (WHERE s.created_at >= ${from.toISOString()}::timestamptz)::int AS minute,
      count(*)::int AS today
    FROM form_signups s JOIN forms f ON f.id = s.form_id
    WHERE ${destinationId} = ANY(f.signup_destination_ids) AND s.created_at >= ${day.toISOString()}::timestamptz AND s.created_at < ${to.toISOString()}::timestamptz
    GROUP BY f.id, f.name, f.leave_out_people
    HAVING count(*) FILTER (WHERE s.created_at >= ${from.toISOString()}::timestamptz) > 0
    ORDER BY f.name, f.id`)) as unknown as Array<{ id: string; name: string; leaveOut: boolean; minute: number; today: number }>;
  if (rows.length === 0) return;
  const carrying = rows.filter((r) => carriesPeople({ keepHours: null, leaveOut: r.leaveOut })).map((r) => r.id);
  const who = new Map<string, PostedPerson[]>();
  if (carrying.length) {
    const people = (await db.execute(sql`
      SELECT s.form_id AS "formId", c.id AS "contactId", c.email, c.first_name AS first, c.last_name AS last
      FROM form_signups s JOIN contacts c ON c.id = s.contact_id
      WHERE s.form_id IN ${carrying} AND s.state = 'confirmed' AND s.created_at >= ${from.toISOString()}::timestamptz AND s.created_at < ${to.toISOString()}::timestamptz
      ORDER BY s.created_at, s.id`)) as unknown as Array<PostedPerson & { formId: string }>;
    for (const p of people) who.set(p.formId, [...(who.get(p.formId) ?? []), { contactId: p.contactId, email: p.email, first: p.first, last: p.last }]);
  }
  const read = rows.map((r) => ({ ...r, people: who.get(r.id) ?? [] }));
  const base = env().BASE_URL.replace(/\/+$/, "");
  const total = rows.reduce((n, r) => n + r.minute, 0);
  const named = new Set(read.flatMap((r) => r.people.map((p) => p.contactId)));
  const message: PostMessage = {
    lines: signupLines(read),
    link: { label: `See it in ${HEAD.name}`, url: rows.length === 1 ? `${base}/forms/${rows[0]!.id}` : `${base}/forms` },
    footer: `Sign-ups for ${await companyName(db)}`,
    data: {
      kind: "signups",
      at: from.toISOString(),
      forms: read.map((r) => ({ form_id: r.id, name: r.name, signups: r.minute, today: r.today, ...(r.people.length ? { people: r.people.map((p) => ({ contact_id: p.contactId, email: p.email, first_name: p.first, last_name: p.last })) } : {}) })),
    },
  };
  // A post naming one person is theirs: erasing them deletes it while it waits.
  await queuePost(db, { destinationId, source: "signup", eventType: "growth.forms.signups", summary: `${total} ${total === 1 ? "sign-up" : "sign-ups"}`, message, contactId: named.size === 1 ? [...named][0]! : null });
}
