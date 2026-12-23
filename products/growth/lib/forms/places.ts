import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { HEAD } from "@/lib/brand/head";
import type { FormRow } from "./forms";
import { pampasLink } from "./pampas-client";
import { confirmationProblem } from "./switched-off";

export interface FormPlace {
  kind: "page" | "post" | "blog" | "site";
  name: string;
  href: string;
}

export async function formPlaces(dbx: DbOrTx, formId: string): Promise<FormPlace[]> {
  const rows = (await dbx.execute(sql`
    SELECT 'page' AS kind, p.id, p.name FROM pages p JOIN page_versions v ON v.id = p.live_version_id
      WHERE p.archived_at IS NULL AND ${formId} = ANY(v.form_ids)
    UNION ALL
    SELECT 'post', bp.id, coalesce(nullif(bp.headline, ''), bp.slug) FROM blog_posts bp JOIN blog_post_versions bv ON bv.id = bp.live_version_id
      WHERE bp.archived_at IS NULL AND ${formId} = ANY(bv.form_ids)
    UNION ALL
    SELECT 'blog', b.id, b.name FROM blog b WHERE b.end_form_id = ${formId}
    UNION ALL
    SELECT 'site', s.id, s.name FROM sites s WHERE s.archived_at IS NULL AND s.switched_off_at IS NULL AND ${formId} = ANY(s.form_ids)
    ORDER BY 1, 3, 2`)) as unknown as Array<{ kind: FormPlace["kind"]; id: string; name: string }>;
  const href = (kind: FormPlace["kind"], id: string): string =>
    kind === "page" ? `/pages/${id}` : kind === "post" ? `/blog/${id}` : kind === "blog" ? "/blog/settings" : `/sites/${id}`;
  return rows.map((r) => ({ kind: r.kind, name: r.name, href: href(r.kind, r.id) }));
}

export const PLACE_WORDS: Readonly<Record<FormPlace["kind"], string>> = {
  page: "Page",
  post: "Blog post",
  blog: "The end of every blog post",
  site: "Website",
};

export type PampasStanding =
  | { state: "not_connected"; words: string; connectHref: string | null }
  | { state: "switched_off"; words: string }
  | { state: "being_made"; words: string }
  | { state: "paused"; words: string }
  | { state: "showing"; words: string };

export const PAMPAS_STANDING_COPY = {
  notConnected: `Pampas makes and shows every sign-up form, and it is not connected to ${HEAD.name} on this server, so there are no sign-up forms to fill in. Sign-ups already taken are kept.`,
  connect: "An Owner connects the two in Admin, on Products.",
  connectAlone: `Install Pampas beside ${HEAD.name} and connect the two; forms made here are then made on Pampas by themselves.`,
  switchedOff: "This form is switched off, so it is not on Pampas yet. It is made there when a person turns it on.",
  beingMade: "Pampas is making this form. It takes a few minutes; until then every place that shows it says sign-ups are paused. If it still says this after that, check in Admin, on Products, that Pampas is running and up to date.",
  noTopic: "Every topic this form joins people to is archived, so each place that shows it says sign-ups are paused. Choose a topic below.",
  showing: "Pampas shows this form everywhere it appears, and sends each response here.",
} as const;

/** Where an Owner connects Pampas, or null for an install with no Admin. */
export function connectPampasHref(): string | null {
  const setup = serverSetupUrl();
  return setup ? new URL("/products", setup).toString() : null;
}

/** The standing every form has while Pampas is not connected, or null while it is: the Forms list and Share say it once. */
export function notConnected(): Extract<PampasStanding, { state: "not_connected" }> | null {
  return pampasLink() ? null : { state: "not_connected", words: PAMPAS_STANDING_COPY.notConnected, connectHref: connectPampasHref() };
}

export async function pampasStanding(dbx: DbOrTx, form: Pick<FormRow, "switchedOffAt" | "pampasForm">, liveTopics: number): Promise<PampasStanding> {
  const off = notConnected();
  if (off) return off;
  if (form.switchedOffAt) return { state: "switched_off", words: PAMPAS_STANDING_COPY.switchedOff };
  if (!form.pampasForm?.address) return { state: "being_made", words: PAMPAS_STANDING_COPY.beingMade };
  if (liveTopics === 0) return { state: "paused", words: PAMPAS_STANDING_COPY.noTopic };
  const mail = await confirmationProblem(dbx);
  if (mail) return { state: "paused", words: mail };
  return { state: "showing", words: PAMPAS_STANDING_COPY.showing };
}
