import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { resetDb } from "@/lib/test/db";
import { proxy } from "../../proxy";
import contact from "../../templates/contact.json";
import HostedFormPage from "../../app/f/[key]/page";
import { HEAD_HTML_MAX_BYTES } from "./stamp";
import { headPolicyForKey } from "./service";

const requestState = vi.hoisted(() => ({ nonce: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pampas-nonce": requestState.nonce }),
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); } }));

describe("headPolicyForKey", () => {
  beforeEach(resetDb);

  async function publishedForm() {
    const created = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(created.formId, { type: "system" }, {
      retention: { responseDays: 365, fileDays: 365 },
    });
    return created.formId;
  }

  it("returns the head presence and hosts for a published ungated form", async () => {
    const formId = await publishedForm();
    await db.update(forms).set({
      customHeadHtml: "<script>owner()</script>",
      customHeadHosts: ["https://cdn.example", "https://events.example"],
    }).where(eq(forms.id, formId));

    await expect(headPolicyForKey("contact")).resolves.toEqual({
      hosts: ["https://cdn.example", "https://events.example"],
      hasHeadHtml: true,
      // The form's own allow list, which now also decides who may FRAME it.
      // Empty here, and empty is what keeps `frame-ancestors 'none'`.
      embedOrigins: [],
      imageOrigins: [],
    });
  });

  it("names the published version's cover-image hosts, which the hosted page must load", async () => {
    const formId = await publishedForm();
    const [{ definition }] = await db.select({ definition: formVersions.definition }).from(formVersions).where(eq(formVersions.formId, formId));
    const covered = { ...definition, pages: definition.pages.map((page, index) => (index === 0 ? { ...page, coverImage: "https://images.example/cover.png" } : page)) };
    await db.update(formVersions).set({ definition: covered }).where(eq(formVersions.formId, formId));

    await expect(headPolicyForKey("contact")).resolves.toMatchObject({ imageOrigins: ["https://images.example"] });
  });

  it("carries the form's allowed origins, which is what lets it be framed", async () => {
    // The same list the React embed uses for CORS now also answers "who may
    // frame this page". Not a second list: a site already trusted to create and
    // save responses through the embed is trusted with the form, and framing it
    // is strictly less privileged than submitting to it. This is the read the
    // Fennec partner portal depends on — without it the referral form renders as
    // a blank box inside the portal.
    const formId = await publishedForm();
    await db.update(forms).set({
      allowedOrigins: ["https://crm.codefox.ai"],
    }).where(eq(forms.id, formId));

    await expect(headPolicyForKey("contact")).resolves.toEqual({
      hosts: [],
      hasHeadHtml: false,
      embedOrigins: ["https://crm.codefox.ai"],
      imageOrigins: [],
    });
  });

  it("returns no policy for draft or missing forms, and no head HTML for a password-gated one, which stays embeddable", async () => {
    const draft = await importDefinition(contact, { key: "draft", name: "Draft", dev: true });
    await db.update(forms).set({
      customHeadHtml: "<script>draft()</script>",
      customHeadHosts: ["https://draft.example"],
    }).where(eq(forms.id, draft.formId));

    const formId = await publishedForm();
    await db.update(forms).set({
      customHeadHtml: "<script>secret()</script>",
      customHeadHosts: ["https://secret.example"],
      passwordHash: "argon2-placeholder",
      allowedOrigins: ["https://crm.codefox.ai"],
    }).where(eq(forms.id, formId));

    await expect(headPolicyForKey("draft")).resolves.toBeNull();
    await expect(headPolicyForKey("missing")).resolves.toBeNull();
    await expect(headPolicyForKey("contact")).resolves.toEqual({
      hosts: [],
      hasHeadHtml: false,
      embedOrigins: ["https://crm.codefox.ai"],
      imageOrigins: [],
    });
  });

  it("does not widen policy for head HTML over the UTF-8 byte cap", async () => {
    const formId = await publishedForm();
    await db.update(forms).set({
      customHeadHtml: "x".repeat(HEAD_HTML_MAX_BYTES + 1),
      customHeadHosts: ["https://oversize.example"],
    }).where(eq(forms.id, formId));

    await expect(headPolicyForKey("contact")).resolves.toEqual({
      hosts: ["https://oversize.example"],
      hasHeadHtml: false,
      embedOrigins: [],
      imageOrigins: [],
    });
  });
});

describe("hosted head HTML plumbing", () => {
  beforeEach(resetDb);

  async function seed(key: string, passwordHash: string | null = null) {
    const created = await importDefinition(contact, { key, name: "Head HTML", dev: true });
    await publishForm(created.formId, { type: "system" }, {
      retention: { responseDays: 365, fileDays: 365 },
    });
    await db.update(forms).set({
      customHeadHtml: '<script data-head-integration="yes">window.headIntegration = true</script>',
      customHeadHosts: ["https://cdn.example"],
      passwordHash,
    }).where(eq(forms.id, created.formId));
  }

  async function proxiedPage(key: string) {
    const url = new URL(`/f/${key}`, env().FORMS_ORIGIN);
    const response = await proxy(new NextRequest(url, { headers: { host: url.host } }));
    requestState.nonce = response.headers.get("x-middleware-request-x-pampas-nonce") ?? "";
    const page = await HostedFormPage({
      params: Promise.resolve({ key }),
      searchParams: Promise.resolve({}),
    });
    return {
      csp: response.headers.get("content-security-policy") ?? "",
      body: renderToStaticMarkup(page),
      nonce: requestState.nonce,
    };
  }

  it("shares the proxy nonce with stamped /f HTML and excludes gated hosts and bytes", async () => {
    await seed("head-open");
    const open = await proxiedPage("head-open");
    expect(open.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(open.csp).toContain("https://cdn.example");
    expect(open.csp).toContain(`'nonce-${open.nonce}'`);
    expect(open.body).toContain(
      `<script data-head-integration="yes" nonce="${open.nonce}">window.headIntegration = true</script>`,
    );

    await seed("head-gated", "argon2-placeholder");
    const gated = await proxiedPage("head-gated");
    expect(gated.csp).not.toContain("https://cdn.example");
    expect(gated.body).not.toContain("head-integration");
    expect(gated.body).not.toContain("headIntegration");
  });
});
