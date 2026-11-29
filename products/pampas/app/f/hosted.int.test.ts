import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, instanceFonts } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { env } from "@/lib/config/env";
import contact from "../../templates/contact.json";
import HostedFormPage, { generateMetadata } from "./[key]/page";
import { mintDraftPreviewToken } from "@/lib/responses/preview";

vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pampas-nonce": "hosted-test-nonce" }),
}));

async function pageHtml(): Promise<string> {
  const el = await HostedFormPage({ params: Promise.resolve({ key: "contact" }), searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(el);
}

/** The HostedForm element's props — exactly what Next serializes into the flight payload. */
async function hostedProps(sp: Record<string, string>): Promise<{ definition?: unknown; hidden: Record<string, string>; utm: Record<string, string>; prefill?: Record<string, string> }> {
  const el = await HostedFormPage({ params: Promise.resolve({ key: "contact" }), searchParams: Promise.resolve(sp) });
  // The page renders the shell plus an optional sibling <style>, so find the
  // element carrying the renderer props rather than assuming a single child.
  type Props = { definition?: unknown; hidden: Record<string, string>; utm: Record<string, string>; prefill?: Record<string, string> };
  const find = (node: unknown): Props | undefined => {
    if (!node || typeof node !== "object") return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child);
        if (hit) return hit;
      }
      return undefined;
    }
    const props = (node as { props?: Record<string, unknown> }).props;
    if (!props) return undefined;
    if ("hidden" in props && "utm" in props) return props as Props;
    return find(props.children);
  };
  const found = find(el);
  if (!found) throw new Error("hosted page rendered no element carrying renderer props");
  return found;
}

describe("hosted /f/{key} page", () => {
  beforeEach(resetDb);

  it("previews the working definition of a never-published form for a valid token only, unsaved and unindexed", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const render = (preview: string) => HostedFormPage({ params: Promise.resolve({ key: "contact" }), searchParams: Promise.resolve({ preview }) });

    const html = renderToStaticMarkup(await render(mintDraftPreviewToken(formId)));
    expect(html).toContain("Preview: answers are not saved.");
    expect(html).toContain("Your name");
    const props = await hostedProps({ preview: mintDraftPreviewToken(formId) }) as { mode?: string };
    expect(props.mode).toBe("preview"); // offline renderer: no draft, no response row

    // A published form previews its working copy, not the live version.
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const [stored] = await db.select().from(forms).where(eq(forms.id, formId));
    await db.update(forms).set({ workingDefinition: { ...stored.workingDefinition, fields: stored.workingDefinition.fields.map((f, i) => i === 0 ? { ...f, label: "Draft-only label" } : f) } }).where(eq(forms.id, formId));
    expect(renderToStaticMarkup(await render(mintDraftPreviewToken(formId)))).toContain("Draft-only label");
    expect(await pageHtml()).not.toContain("Draft-only label");

    // Another form's token or an expired one falls back to the live form, with no preview banner.
    const wrong = renderToStaticMarkup(await render(mintDraftPreviewToken("frm_other")));
    expect(wrong).not.toContain("Preview: answers are not saved.");
    expect(wrong).not.toContain("Draft-only label");
    const expired = renderToStaticMarkup(await render(mintDraftPreviewToken(formId, Date.now() - 2 * 60 * 60 * 1000)));
    expect(expired).not.toContain("Draft-only label");

    const meta = await generateMetadata({ params: Promise.resolve({ key: "contact" }), searchParams: Promise.resolve({ preview: "x" }) });
    expect(meta.robots).toEqual({ index: false, follow: false });
  });

  it("inlines the definition for an ungated form but ships a password form as a live-mode shell with no field labels", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    // Baseline: the ungated page inlines the definition, so field labels appear in the HTML.
    const open = await pageHtml();
    expect(open).toContain("Your name");

    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, formId));

    // Gated: the definition must NOT be inlined — no field label, no definition JSON, just
    // the live-mode shell (the renderer fetches, hits 401 and shows the gate client-side).
    const gated = await pageHtml();
    expect(gated).toContain("pf-form--loading");
    for (const field of contact.fields) expect(gated).not.toContain(field.label);
    expect(gated).not.toContain("hiddenFields");
    expect(gated).not.toContain("schemaVersion");
  });

  it("emits installed @font-face CSS only after the password gate", async () => {
    const fontId = "fnt_abcdefghijklmnop";
    await db.insert(instanceFonts).values({
      id: fontId,
      family: "Sora",
      weights: [400, 500, 600, 700],
      files: [400, 500, 600, 700].map((weight) => ({
        weight,
        file: `fonts/${fontId}/${weight}.woff2`,
      })),
      license: "OFL",
    });
    const definition = {
      ...contact,
      theme: { ...contact.theme, fontFamily: "Sora" },
    };
    const { formId } = await importDefinition(definition, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    const open = await pageHtml();
    expect(open).toContain("@font-face");
    expect(open).toContain(`/api/public/fonts/${fontId}/400.woff2`);
    expect(open).toContain("--pf-font:");
    expect(open).toContain("system-ui, sans-serif");

    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, formId));

    const gated = await pageHtml();
    expect(gated).not.toContain("@font-face");
    expect(gated).not.toContain(`/api/public/fonts/${fontId}`);
    expect(gated).not.toContain("Sora");
  });

  it("stamps immediate owner head HTML and emits no bytes after a password gate", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.update(forms).set({
      customHeadHtml: '<meta name="owner-marker" content="visible"><script>window.ownerMarker = true</script>',
      customHeadHosts: ["https://cdn.example"],
    }).where(eq(forms.id, formId));

    const open = await pageHtml();
    expect(open).toContain('name="owner-marker"');
    expect(open).toContain('<script nonce="hosted-test-nonce">window.ownerMarker = true</script>');

    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, formId));
    const gated = await pageHtml();
    expect(gated).not.toContain("owner-marker");
    expect(gated).not.toContain("ownerMarker");
    expect(gated).not.toContain("cdn.example");
  });

  it("carries after-welcome owner HTML as a nonce-bearing inert JSON island", async () => {
    const definition = {
      ...contact,
      screens: {
        ...contact.screens,
        welcome: { title: "Welcome" },
      },
    };
    const { formId } = await importDefinition(definition, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.update(forms).set({
      settings: {
        retention: { responseDays: 365, fileDays: 365 },
        headHtml: { mode: "after_welcome" },
      },
      customHeadHtml: '<script data-owner="deferred">window.deferredOwner = true</script>',
    }).where(eq(forms.id, formId));

    const html = await pageHtml();
    expect(html).toContain('id="pf-head-island"');
    expect(html).toContain('nonce="hosted-test-nonce"');
    expect(html).toContain("\\u003cscript data-owner=\\\"deferred\\\" nonce=\\\"hosted-test-nonce\\\"");
    expect(html).not.toContain('<script data-owner="deferred" nonce="hosted-test-nonce">');
  });

  it("passes the caller's params through the gated page unfiltered — no hidden-field-name oracle in the flight payload", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    // "source" IS a hidden field of the contact template; "guess" is not.
    const sp = { source: "x", guess: "1", embed: "0", pw: "z", utm_source: "news", preview: "tok" };

    // Ungated baseline: hidden is filtered against def.hiddenFields (the definition is public here anyway).
    const open = await hostedProps(sp);
    expect(open.hidden).toEqual({ source: "x" });

    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, formId));

    // Gated: matched and unmatched keys must travel IDENTICALLY — the props (which Next
    // serializes into the page's flight payload) may carry only what the caller already
    // sent, nothing derived from the definition. Reserved keys stay out; createDraft
    // re-filters against def.hiddenFields server-side, so nothing is lost.
    const gated = await hostedProps(sp);
    expect(gated.definition).toBeUndefined();
    expect(gated.hidden).toEqual({ source: "x", guess: "1" });
    expect(gated.utm).toEqual({ utm_source: "news" });
  });

  it("builds prefill from the params: prefillable keys only when ungated, unfiltered candidates when gated", async () => {
    const prefillDef = {
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      hiddenFields: ["source"],
      screens: { thankYou: { title: "Thanks" } },
      fields: [
        { id: "email", key: "email", type: "email", label: "Work email", pageId: "p1", prefillable: true },
        { id: "ref", key: "ref", type: "short_text", label: "Reference", pageId: "p1", prefillable: true },
        { id: "nick", key: "nick", type: "short_text", label: "Nickname", pageId: "p1" },
      ],
    };
    const { formId } = await importDefinition(prefillDef, { key: "contact", name: "Prefill", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const sp = {
      email: "a@b.c",            // prefillable -> in
      ref: "x".repeat(501),      // prefillable but over the 500-char cap -> out
      nick: "Mallory",           // exists but NOT prefillable -> out (ungated)
      source: "tw",              // declared hidden key wins -> captured as hidden, never prefilled (ungated)
      guess: "1",                // matches nothing -> out (ungated)
      utm_source: "news", pw: "z", preview: "tok", embed: "0", // reserved / utm -> never prefill
    };

    const open = await hostedProps(sp);
    expect(open.prefill).toEqual({ email: "a@b.c" });
    expect(open.hidden).toEqual({ source: "tw" });

    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, formId));

    // Gated: no definition-derived filtering may happen server-side (the Task 10 oracle rule),
    // so prefillable-matched and unmatched keys travel IDENTICALLY as caller-derived candidates
    // (reserved/utm out, 500-char cap applied); the renderer filters by `prefillable` itself
    // once the definition arrives post-gate.
    const gated = await hostedProps(sp);
    expect(gated.definition).toBeUndefined();
    expect(gated.prefill).toEqual({ email: "a@b.c", nick: "Mallory", source: "tw", guess: "1" });
  });

  it("titles every hosted form with its own name, and links the form image only for an ungated, opted-in published form", async () => {
    const open = await importDefinition(contact, { key: "metadata_open", name: "Metadata open", dev: true });
    await publishForm(open.formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    // `absolute`, not a bare string: this is the respondent's tab on somebody else's hosted form, and
    // the root template would otherwise append " · Pampas Forms". The description, card and app name
    // are replaced too, so nothing of Pampas' own marketing reaches the respondent's head (white label).
    await expect(generateMetadata({ params: Promise.resolve({ key: "metadata_open" }) })).resolves.toEqual({
      title: { absolute: "Metadata open" },
      description: null,
      applicationName: null,
      openGraph: {
        type: "website",
        title: "Metadata open",
        images: [`${env().FORMS_ORIGIN}/api/public/og/metadata_open?v=1`],
      },
      twitter: {
        card: "summary_large_image",
        title: "Metadata open",
        images: [`${env().FORMS_ORIGIN}/api/public/og/metadata_open?v=1`],
      },
    });

    const gated = await importDefinition(contact, { key: "metadata_gated", name: "Metadata secret", dev: true });
    await publishForm(gated.formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.update(forms).set({ passwordHash: await hashPassword("hunter42") }).where(eq(forms.id, gated.formId));

    const optedOut = await importDefinition(contact, { key: "metadata_disabled", name: "Metadata disabled", dev: true });
    await publishForm(optedOut.formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await db.update(forms).set({
      settings: { retention: { responseDays: 365, fileDays: 365 }, ogImage: false },
    }).where(eq(forms.id, optedOut.formId));

    const generic = (title: string) => ({
      title: { absolute: title },
      description: null,
      applicationName: null,
      openGraph: { type: "website", title, images: [`${env().FORMS_ORIGIN}/api/public/og/_generic`] },
      twitter: { card: "summary", title, images: [`${env().FORMS_ORIGIN}/api/public/og/_generic`] },
    });
    // Gated: nothing about the form before the password, not even its name.
    await expect(generateMetadata({ params: Promise.resolve({ key: "metadata_gated" }) })).resolves.toEqual(generic("Password required"));
    // Opted out of the image: still the form's own title, on the neutral image.
    await expect(generateMetadata({ params: Promise.resolve({ key: "metadata_disabled" }) })).resolves.toEqual(generic("Metadata disabled"));
    await expect(generateMetadata({ params: Promise.resolve({ key: "metadata_unknown" }) })).resolves.toEqual(generic("Form not found"));
  });
});
