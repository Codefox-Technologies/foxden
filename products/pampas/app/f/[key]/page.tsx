import { notFound } from "next/navigation";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { cache } from "react";
import { loadPublished } from "@/lib/forms/service";
import { closedState, submittedResponseCount } from "@/lib/forms/closing";
import { env } from "@/lib/config/env";
import { resolveStrings, resolveTheme } from "@codefoxai/pampas-core";
import { respondentHostStyle } from "@/app/respondent-host";
import { fontFaceCss } from "@/lib/fonts/service";
import { publicFormDisclosure, publicFormTitle } from "@/lib/forms/public-payload";
import { headHtmlWithinLimit, stampScriptNonces } from "@/lib/head-html/stamp";
import { HostedForm } from "./HostedForm";
import { genericOgMetadata, respondentMetadata } from "@/lib/og/metadata";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { verifyDraftPreviewToken } from "@/lib/responses/preview";
import { sanitizeCss } from "@/lib/sanitize/css";
import { GROWTH_CONTEXT_PARAM } from "@codefox/shared/contracts/pampas-growth.ts";
import { growthDestinationOf, verifyGrowthContext, withoutFields } from "@/lib/growth/context";
import { FrameHeight } from "./FrameMessages";
import { reservedHidden } from "@/lib/responses/hidden";
import type { FormDefinition } from "@codefoxai/pampas-core";
export const dynamic = "force-dynamic";
const RESERVED = new Set(["preview", "embed", "pw", "keep"]);
const loadPublishedCached = cache(loadPublished);

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const { key } = await params;
  // A preview link names nothing and is never indexed, valid token or not.
  if ((await searchParams)?.preview) return { ...genericOgMetadata("Preview"), robots: { index: false, follow: false } };
  const pub = await loadPublishedCached(key);
  // A gated form names nothing before the password; an unknown key gets not-found's own title.
  if (!pub) return genericOgMetadata("Form not found");
  if (pub.form.passwordHash !== null) return genericOgMetadata("Password required");
  // The respondent's tab and link card are the form's own: its public title and welcome line,
  // never the root layout's Pampas description or card (white label).
  const def = pub.version.definition;
  const image = pub.form.status === "published" && pub.form.settings.ogImage !== false
    ? `${env().FORMS_ORIGIN}/api/public/og/${encodeURIComponent(key)}?v=${pub.version.number}`
    : undefined;
  return respondentMetadata({
    title: publicFormTitle(pub),
    description: def.screens.welcome?.message,
    image,
    icon: def.theme.logo || undefined,
  });
}

function HeadHtml({ html }: { html: string }) {
  return <head dangerouslySetInnerHTML={{ __html: html }} />;
}

function HeadHtmlIsland({ html, nonce }: { html: string; nonce: string }) {
  const payload = JSON.stringify(html).replace(/</g, "\\u003c");
  return <script
    type="application/json"
    id="pf-head-island"
    nonce={nonce}
    dangerouslySetInnerHTML={{ __html: payload }}
  />;
}

/** The builder's Preview: the WORKING definition for whoever holds a live preview-draft token, or null. */
async function loadDraftPreview(key: string, token: string): Promise<FormDefinition | null> {
  const [form] = await db.select({ id: forms.id, definition: forms.workingDefinition }).from(forms).where(eq(forms.key, key)).limit(1);
  return form && verifyDraftPreviewToken(token, form.id) ? form.definition : null;
}

function PreviewNotice() {
  return (
    <div role="status" className="mx-auto mb-4 w-full max-w-[720px] rounded-md bg-accent-fill px-3 py-1.5 text-center text-sm text-accent-fg">
      Preview: answers are not saved.
    </div>
  );
}

export default async function HostedFormPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { key } = await params;
  const previewToken = (await searchParams).preview;
  const draft = typeof previewToken === "string" && previewToken ? await loadDraftPreview(key, previewToken) : null;
  if (draft) {
    // Offline "preview" mode: no draft, no response, nothing stored; no password gate, head HTML or closed card.
    const theme = resolveTheme(draft.theme);
    const fontCss = theme.fontFamily ? await fontFaceCss(theme.fontFamily) : null;
    const fontStack = fontCss && theme.fontFamily ? `${JSON.stringify(theme.fontFamily)}, system-ui, sans-serif` : null;
    const css = [
      fontCss,
      fontStack ? `.pf-form { --pf-font: ${fontStack}; }` : null,
      draft.theme.customCss ? sanitizeCss(draft.theme.customCss, [env().FORMS_ORIGIN, env().BASE_URL]).css : null,
    ].filter(Boolean).join("\n");
    return (
      <main className="pf-host" style={respondentHostStyle(theme)}>
        <PreviewNotice />
        <HostedForm formKey={key} definition={fontStack ? { ...draft, theme: { ...draft.theme, fontFamily: fontStack } } : draft}
          mode="preview" baseUrl={env().FORMS_ORIGIN} hidden={{}} utm={{}} embed={false}
          /* the token keeps the renderer off this key's local answer mirror; mode "preview" never sends it */
          preview={previewToken as string}
          strings={resolveStrings(draft.settings.locale)} />
        {css ? <style>{css}</style> : null}
      </main>
    );
  }
  const pub = await loadPublishedCached(key);
  if (!pub) notFound();
  const def = pub.version.definition;
  const sp = await searchParams;
  const flat = Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] ?? "" : v ?? ""]));
  const utm = Object.fromEntries(Object.entries(flat).filter(([k]) => k.startsWith("utm_")));
  if (pub.form.passwordHash) {
    // Password-gated: the definition must not be inlined, since it would sit in the HTML source, and nothing
    // else may leak, not even the closed state. The renderer fetches it, gets a 401 and shows the gate.
    // These props serialize into the page, so pass the caller's own params through unfiltered (minus reserved
    // keys): matching them against def.hiddenFields would let somebody guess hidden-field names. createDraft
    // filters them server-side.
    const passthrough = Object.fromEntries(Object.entries(flat).filter(([k]) => !RESERVED.has(k) && !k.startsWith("utm_")));
    // Prefill candidates stay caller-derived too: the same passthrough params (500-char cap
    // aside) — the renderer filters by `prefillable` itself once the definition arrives post-gate.
    const prefillCandidates = Object.fromEntries(Object.entries(passthrough).filter(([, v]) => v.length <= 500));
    return (
      <main className="pf-host" style={respondentHostStyle()}>
        <HostedForm formKey={key} baseUrl={env().FORMS_ORIGIN} hidden={passthrough} utm={utm} prefill={prefillCandidates} embed={flat.embed === "1"} preview={flat.preview || undefined} testMode={pub.form.testMode} keepDraft={flat.keep !== "0"} />
      </main>
    );
  }
  const nonce = (await headers()).get("x-pampas-nonce");
  const disclosure = await publicFormDisclosure(pub);
  const customHeadHtml = pub.form.customHeadHtml;
  const stampedHeadHtml = nonce && customHeadHtml && headHtmlWithinLimit(customHeadHtml)
    ? stampScriptNonces(customHeadHtml, nonce)
    : null;
  const headHtmlMode = pub.form.settings.headHtml?.mode === "after_welcome"
    ? "after_welcome"
    : "immediate";
  const theme = resolveTheme(def.theme);
  const hostedFontCss = theme.fontFamily ? await fontFaceCss(theme.fontFamily) : null;
  const hostedFontStack = hostedFontCss && theme.fontFamily
    ? `${JSON.stringify(theme.fontFamily)}, system-ui, sans-serif`
    : null;
  let shown = def;
  // Growth's context token, read from the address and verified here (and again when the draft is made): the questions
  // it already has answers to are left out of what is drawn. Absent or bad: the whole form, no error.
  const growthConfig = await growthDestinationOf(pub.form.id);
  const growth = verifyGrowthContext(growthConfig, pub.form, def, flat[GROWTH_CONTEXT_PARAM]);
  if (growth) shown = withoutFields(def, growth.fields);
  const hostedDefinition = hostedFontStack
    ? { ...shown, theme: { ...shown.theme, fontFamily: hostedFontStack } }
    : shown;
  const themeCss = [
    hostedFontCss,
    hostedFontStack ? `.pf-form { --pf-font: ${hostedFontStack}; }` : null,
    def.theme.customCss || null,
  ].filter((value): value is string => value !== null).join("\n");
  const hostStyle = respondentHostStyle(theme);
  // A form can word its own button (`forms.settings.submitLabel`).
  const strings = { ...resolveStrings(def.settings.locale), ...(pub.form.settings.submitLabel ? { submit: pub.form.settings.submitLabel } : {}) };
  const hidden: Record<string, string> = {
    // Keys a destination reserves for itself (`lib/responses/hidden.ts`).
    ...(await reservedHidden(pub.form.id, flat)),
    ...Object.fromEntries(Object.entries(flat).filter(([k]) => k !== "preview" && def.hiddenFields.includes(k))),
  };
  // The verified token goes back with the draft request, which reads it again; a bad one is not sent on.
  if (growthConfig) delete hidden[GROWTH_CONTEXT_PARAM];
  if (growth) hidden[GROWTH_CONTEXT_PARAM] = flat[GROWTH_CONTEXT_PARAM];
  // URL prefill (§5): params naming a prefillable field's key, capped at 500 chars — reserved
  // params, utm_*, and declared hidden keys stay out (hidden wins: captured, never rendered).
  const prefillableKeys = new Set(def.fields.filter((f) => f.prefillable).map((f) => f.key));
  const prefill = Object.fromEntries(Object.entries(flat).filter(([k, v]) =>
    !RESERVED.has(k) && !k.startsWith("utm_") && !def.hiddenFields.includes(k) && prefillableKeys.has(k) && v.length <= 500));
  if (growthConfig) delete prefill[GROWTH_CONTEXT_PARAM];
  const { closed, closedMessage } = closedState(pub.form.status, def, await submittedResponseCount(pub.form.id), new Date(), pub.version.withdrawnAt);
  const title = publicFormTitle(pub);
  if (closed) {
    // Static server-rendered closed card: the definition never ships to the client and no Form mounts.
    // It wears the form's own ground and logo, unboxed like the live form, and says only that it is
    // closed: no disclosure, since a closed form collects nothing.
    const page = (
      <main className="pf-host" style={hostStyle} data-embed={flat.embed === "1" ? "" : undefined}>
        {flat.embed === "1" ? <FrameHeight form={key} /> : null}
        <div className="pf-form pf-form--closed" style={{ border: "none" }}>
          {theme.logo ? <img className="pf-logo" src={theme.logo} alt="" style={{ marginInline: "auto" }} /> : null}
          <h1>{title}</h1>
          <p>{closedMessage ?? strings.closed}</p>
        </div>
        {themeCss ? <style>{themeCss}</style> : null}
      </main>
    );
    return stampedHeadHtml ? <><HeadHtml html={stampedHeadHtml} />{page}</> : page;
  }
  const page = (
    <main className="pf-host" style={hostStyle} data-embed={flat.embed === "1" ? "" : undefined}>
      <HostedForm formKey={key} definition={hostedDefinition} disclosure={disclosure} baseUrl={env().FORMS_ORIGIN} hidden={hidden} utm={utm} prefill={prefill} embed={flat.embed === "1"} preview={flat.preview || undefined} strings={strings}
        keepDraft={flat.keep !== "0"}
        testMode={pub.form.testMode}
        title={def.screens.welcome?.title?.trim() ? undefined : title} />
      {themeCss ? <style>{themeCss}</style> : null}
    </main>
  );
  if (!stampedHeadHtml) return page;
  return <>
    {headHtmlMode === "after_welcome" && def.screens.welcome
      ? <HeadHtmlIsland html={stampedHeadHtml} nonce={nonce!} />
      : <HeadHtml html={stampedHeadHtml} />}
    {page}
  </>;
}
