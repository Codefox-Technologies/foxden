import { GROWTH_CONTEXT_PARAM, signGrowthContext, type GrowthContext } from "@codefox/shared/contracts/pampas-growth.ts";
import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import type { ShowingPlace } from "@/lib/db/schema";
import { knownPerson } from "@/lib/feedback/known";
import { postShowingForm } from "@/lib/blog/showing";
import { pageShowingForm } from "@/lib/pages/showing";
import { VARIANT_FIELD } from "@/lib/pages/assignment";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { keepVisitorField } from "@/lib/revenue/visitor-field";
import { siteByKeyShowsForm, siteVia } from "@/lib/sites/doors";
import { formExtras } from "./extras";
import { formByKey } from "./forms";
import { showAllowed } from "./guards";
import { pampasLink } from "./pampas-client";
import { paramInputs } from "./params";
import { fieldName } from "./profile";
import { fieldsFor } from "./profile-read";
import { recordShowing } from "./showing";
import { confirmationCanGo, liveTopicsOf } from "./signup";

/**
 * The place is checked, never believed: a `page` or `post` counts only while it is live and shows this form; a `site`
 * only while it is live and lists the form, and, where the browser says which page it is on, only from one of the
 * site's own origins. Anything else is no place: the form still shows, and counts for nothing.
 * Who the visitor is is known only by `knownPerson`'s proofs, and only an email link's proof joins the sign-up to its
 * contact. The token's `skip` names fields and never a value.
 * A browser whose Global Privacy Control is a no (`honour_gpc`) keeps no remembered-browser id and no ad click id.
 */

export type ShowAnswer = { kind: "redirect"; location: string } | { kind: "paused"; state: "paused" | "closed" | "busy"; framed: boolean };

const SHORT = /^[A-Za-z0-9]{22}$/;
const VARIANT = /^ptv_[0-9A-Za-z]{16}$/;
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const UTM_MAX = 200;

const originOfHeader = (value: string | null): string | null => {
  if (!value || value.length > 2000) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
};

/** The fields a Pampas form carries for a Swift form's field, by the contract's name: attribute keys lower-cased as Pampas holds them. */
const pampasName = (f: Parameters<typeof fieldName>[0]): string => fieldName(f).toLowerCase();

export async function showForm(db: Db, req: Request, key: string, now: Date = new Date()): Promise<ShowAnswer> {
  const query = new URL(req.url).searchParams;
  const dest = req.headers.get("sec-fetch-dest");
  const framed = dest === "iframe" || dest === "frame" || query.get("embed") === "1";
  const paused = (state: "paused" | "closed" | "busy"): ShowAnswer => ({ kind: "paused", state, framed });
  if (!showAllowed(clientIp(req) ?? "unknown")) return paused("busy");
  const form = await formByKey(db, key);
  if (!form || form.archivedAt) return paused("closed");
  const link = pampasLink();
  const address = form.pampasForm?.address;
  if (form.switchedOffAt || !link || !form.pampasForm || !address || (await liveTopicsOf(db, form)).length === 0 || !(await confirmationCanGo(db))) return paused("paused");

  // ---- the place, checked, never believed ----
  const seenFrom = originOfHeader(req.headers.get("origin")) ?? originOfHeader(req.headers.get("referer"));
  const page = query.has("page") ? await pageShowingForm(db, query.get("page"), form.id) : null;
  const post = !page && query.has("post") ? await postShowingForm(db, query.get("post"), form.id) : null;
  let site = query.has("site") ? await siteByKeyShowsForm(query.get("site")!, form.id, db) : null;
  if (site && seenFrom && !site.origins.includes(seenFrom)) site = null;
  const via = site ? (siteVia(query.get("via")) ?? "script") : null;
  const place: ShowingPlace = post ? "post" : page ? "page" : via ? via : framed ? "embed" : "hosted";
  const siteOrigin = site ? (seenFrom ?? site.origins[0] ?? null) : null;

  // ---- what the visitor's privacy choices allow of it ----
  const gpcIsNo = req.headers.get("sec-gpc") === "1" && (await getRevenueSettings(db)).honourGpc;
  const values = new FormData();
  const claimed = query.get("v");
  if (claimed && SHORT.test(claimed)) values.set("_gv", claimed);
  await keepVisitorField(new Request(req.url, { headers: { cookie: req.headers.get("cookie") ?? "", ...(seenFrom ? { origin: seenFrom } : {}) } }), values, gpcIsNo, db);
  const visitorRaw = values.get("_gv");
  const visitorId = typeof visitorRaw === "string" ? visitorRaw : null;
  const extras: Record<string, string> = {};
  // Ad click ids and the form's address fields: from the page's own address, passed on. None beside a privacy signal.
  if (!gpcIsNo) for (const e of formExtras(query, now)) extras[e.name] = e.value;
  for (const e of paramInputs(form.addressFields, query)) extras[e.name] = e.value;
  const variant = query.get("variant");
  if (page && variant && VARIANT.test(variant)) extras[VARIANT_FIELD] = variant;

  // ---- who it is, by proof only ----
  const person = await knownPerson(db, { visitor: visitorId ?? undefined, handle: query.get("k") ?? undefined }, now);
  const asked = new Set(await fieldsFor(db, form, person?.contactId ?? null));
  const skip = form.fields.filter((f) => !asked.has(fieldName(f))).map(pampasName).filter((n): n is GrowthContext["skip"][number] => /^(first_name|last_name|company|attr:[a-z][a-z0-9_]{0,59})$/.test(n));

  const showing = await recordShowing(
    db,
    {
      formId: form.id,
      place,
      pageId: page?.pageId ?? null,
      postId: post?.postId ?? null,
      siteId: site?.id ?? null,
      blockId: page?.blockId ?? post?.blockId ?? null,
      host: siteOrigin ? new URL(siteOrigin).hostname : null,
      visitorId,
      gpc: gpcIsNo,
      extras,
      // Only an email link's proof joins the sign-up to its contact.
      contactId: person?.how === "email_link" ? person.contactId : null,
    },
    now,
  );
  const token = signGrowthContext({ v: 1, id: showing.id, form: form.pampasForm.key, skip, exp: Math.floor(showing.expiresAt.getTime() / 1000) }, link.secret);
  const to = new URL(address);
  if (framed) to.searchParams.set("embed", "1");
  to.searchParams.set(GROWTH_CONTEXT_PARAM, token);
  // The campaign's tags pass through to Pampas, which sends them back as a claim, never a proof.
  for (const name of UTM) {
    const v = query.get(name);
    if (v) to.searchParams.set(name, v.slice(0, UTM_MAX));
  }
  return { kind: "redirect", location: to.toString() };
}

export const pausedAddress = (state: "paused" | "closed" | "busy", framed: boolean): string => `${env().BASE_URL.replace(/\/+$/, "")}/sign-ups/${state}${framed ? "?embed=1" : ""}`;
