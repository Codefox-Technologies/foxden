import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { PAMPAS_GROWTH_MAX_FIELDS, GROWTH_PAMPAS_MAX_ORIGINS, type GrowthPampasForm } from "@codefox/shared/contracts/pampas-growth.ts";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { requestPampasSync } from "./ask-pampas";
import type { FormRow } from "./forms";
import { makePampasForm, pampasLink, setPampasOrigins } from "./pampas-client";
import { fieldName } from "./profile";
import { liveTopicsOf } from "./signup";
import { PUBLIC_FORM_COPY } from "./words";

/**
 * A Pampas form is made only for a live form that has none yet: one a tool made while the hold is on is made only
 * when a person turns it on, so nothing is public before then. A repeat is harmless. What Pampas cannot ask is named
 * in the worker log (`left_out`), never dropped without a word.
 */

export const PAMPAS_SYNC_EVERY_MS = 5 * 60 * 1000;
/** The most forms one run makes: a backfill is a few runs, never one long one. */
const MAKE_PER_RUN = 25;

/** What a form has that its Pampas form cannot ask, by short code (never a person's words). */
export type LeftOut = "ads_tick" | "attribute_key" | "after_address";

export interface Converted {
  body: GrowthPampasForm;
  leftOut: LeftOut[];
}

/** The contract's attribute names: `attr:` and a lower-case key of letters, digits and `_`. */
const ATTRIBUTE = /^attr:[a-z][a-z0-9_]{0,59}$/;

export async function pampasBodyOf(db: DbOrTx, form: FormRow): Promise<Converted> {
  const leftOut = new Set<LeftOut>();
  const fields: GrowthPampasForm["fields"] = [];
  for (const f of form.fields.slice(0, PAMPAS_GROWTH_MAX_FIELDS)) {
    const name = f.field === "attribute" ? `attr:${(f.key ?? "").toLowerCase()}` : fieldName(f);
    if (f.field === "attribute" && !ATTRIBUTE.test(name)) {
      leftOut.add("attribute_key");
      continue;
    }
    fields.push({ field: name as GrowthPampasForm["fields"][number]["field"], label: f.label, required: f.required });
  }
  const topics = form.topicMode === "choose" ? (await liveTopicsOf(db, form)).map((t) => ({ id: t.id, name: t.name.slice(0, 120) })) : [];
  const secure = form.afterKind === "redirect" && form.afterUrl?.startsWith("https://");
  if (form.afterKind === "redirect" && form.afterUrl && !secure) leftOut.add("after_address");
  if (form.asksAds) leftOut.add("ads_tick");
  return {
    body: {
      v: 1,
      growth_form_key: form.publicKey,
      name: form.name,
      title: form.title,
      intro: form.intro,
      button_label: form.buttonLabel || "Sign up",
      consent_wording: form.consentWording,
      fields,
      topics,
      after_message: form.afterMessage || PUBLIC_FORM_COPY.defaultMessage,
      after_url: secure ? form.afterUrl : null,
    },
    leftOut: [...leftOut],
  };
}

export type MakeAnswer = "made" | "found" | "skipped" | "waits";

export async function makeFormOnPampas(db: Db, form: FormRow): Promise<MakeAnswer> {
  if (form.kind !== "growth" || form.archivedAt || form.switchedOffAt || form.pampasForm) return "skipped";
  const { body, leftOut } = await pampasBodyOf(db, form);
  const asked = await makePampasForm(body);
  if (!asked.ok) {
    console.warn(`[forms] the Pampas form for ${form.id} was not made (${asked.why}${asked.status ? ` ${asked.status}` : ""}${asked.error ? ` ${asked.error}` : ""}).`);
    return "waits";
  }
  const a = asked.data;
  return db.transaction(async (tx) => {
    // Kept once: a second run of the same answer, or a delivery that paired the form first, changes nothing.
    const [kept] = await tx
      .update(forms)
      .set({ pampasForm: { ...a.pampas_form, address: a.address, editAddress: a.edit_address } })
      .where(and(eq(forms.id, form.id), isNull(forms.pampasForm)))
      .returning({ id: forms.id });
    if (!kept) return "skipped" as const;
    // No activity entry: Admin's activity log has to have words for each action key (products/admin), and this is the
    // system's job, not a person's change.
    if (leftOut.length) console.warn(`[forms] the Pampas form for ${form.id} leaves out what Pampas cannot ask: ${leftOut.join(", ")}.`);
    return a.made ? ("made" as const) : ("found" as const);
  });
}

const originOf = (v: string): string | null => {
  try {
    const u = new URL(v);
    return u.origin === v.replace(/\/+$/, "") && (u.protocol === "https:" || u.hostname === "localhost" || u.hostname.endsWith(".localhost")) ? u.origin : null;
  } catch {
    return null;
  }
};

/**
 * Swift's own, the form's allowed sites, the live sites that list it, and the company's own web addresses whose live
 * pages (a running test's variants too) or blog posts show it.
 */
export async function framingOriginsOf(db: DbOrTx, form: Pick<FormRow, "id" | "allowedOrigins">): Promise<string[]> {
  const out = new Set<string>([new URL(env().BASE_URL).origin]);
  for (const o of form.allowedOrigins) out.add(o);
  const sites = (await db.execute(sql`
    SELECT DISTINCT unnest(origins) AS origin FROM sites
    WHERE archived_at IS NULL AND switched_off_at IS NULL AND ${form.id} = ANY(form_ids)`)) as unknown as Array<{ origin: string }>;
  for (const s of sites) out.add(s.origin);
  const hosts = (await db.execute(sql`
    SELECT DISTINCT d.host FROM page_domains d
    WHERE d.removed_at IS NULL AND (
      EXISTS (SELECT 1 FROM pages p JOIN page_versions v ON v.id = p.live_version_id WHERE p.domain_id = d.id AND p.archived_at IS NULL AND ${form.id} = ANY(v.form_ids))
      OR EXISTS (
        SELECT 1 FROM pages p JOIN page_tests t ON t.page_id = p.id AND t.state = 'running' JOIN page_test_variants tv ON tv.test_id = t.id JOIN page_versions v ON v.id = tv.version_id
        WHERE p.domain_id = d.id AND p.archived_at IS NULL AND ${form.id} = ANY(v.form_ids)
      )
      OR EXISTS (
        SELECT 1 FROM blog b WHERE b.domain_id = d.id AND (
          b.end_form_id = ${form.id}
          OR EXISTS (SELECT 1 FROM blog_posts bp JOIN blog_post_versions bv ON bv.id = bp.live_version_id WHERE bp.archived_at IS NULL AND ${form.id} = ANY(bv.form_ids))
        )
      )
    )`)) as unknown as Array<{ host: string }>;
  for (const h of hosts) out.add(`https://${h.host}`);
  return [...out].map(originOf).filter((o): o is string => o !== null).sort().slice(0, GROWTH_PAMPAS_MAX_ORIGINS);
}

const digestOf = (origins: readonly string[]): string => createHash("sha256").update(JSON.stringify(origins)).digest("base64url").slice(0, 22);

export async function syncFormOrigins(db: Db, form: FormRow): Promise<boolean> {
  if (!form.pampasForm || form.archivedAt) return false;
  const origins = await framingOriginsOf(db, form);
  const digest = digestOf(origins);
  if (digest === form.pampasOriginsSent) return false;
  const sent = await setPampasOrigins(form.publicKey, origins);
  if (!sent.ok) {
    console.warn(`[forms] the origins for ${form.id} were not sent (${sent.why}${sent.status ? ` ${sent.status}` : ""}).`);
    return false;
  }
  await db.update(forms).set({ pampasOriginsSent: digest }).where(eq(forms.id, form.id));
  return true;
}

export interface SyncResult {
  made: number;
  found: number;
  waiting: number;
  origins: number;
}

/** It never throws for what Pampas does: a form it could not reach waits for the next turn. */
export async function runPampasSync(db: Db): Promise<SyncResult> {
  const result: SyncResult = { made: 0, found: 0, waiting: 0, origins: 0 };
  if (!pampasLink()) return result;
  const todo = await db
    .select()
    .from(forms)
    .where(and(eq(forms.kind, "growth"), isNull(forms.archivedAt), isNull(forms.switchedOffAt), isNull(forms.pampasForm)))
    .orderBy(asc(forms.createdAt), asc(forms.id))
    .limit(MAKE_PER_RUN);
  for (const form of todo) {
    const answer = await makeFormOnPampas(db, form);
    if (answer === "made") result.made++;
    else if (answer === "found") result.found++;
    else if (answer === "waits") result.waiting++;
  }
  const paired = await db.select().from(forms).where(and(eq(forms.kind, "growth"), isNull(forms.archivedAt), isNotNull(forms.pampasForm))).orderBy(asc(forms.createdAt), asc(forms.id));
  for (const form of paired) if (await syncFormOrigins(db, form)) result.origins++;
  // More forms than one batch: the next turn starts at once rather than in five minutes.
  if (todo.length === MAKE_PER_RUN && result.waiting === 0) await requestPampasSync(db, `more:${Date.now()}`);
  return result;
}

export async function enqueuePampasSyncOnBoot(dbx: DbOrTx = getDb()): Promise<void> {
  await enqueueChainOnBoot(dbx, "forms.pampas_sync", "forms.pampas_sync:boot");
}

/** The chain's turn (`chain`: queue the next first, so a run that throws still leaves it going) or a one-off asked for at once. */
export async function runPampasSyncJob(db: Db, jobId: string, chain: boolean, now: Date = new Date()): Promise<SyncResult> {
  if (chain) await enqueueNextRun(db, "forms.pampas_sync", jobId, new Date(now.getTime() + PAMPAS_SYNC_EVERY_MS));
  return runPampasSync(db);
}
