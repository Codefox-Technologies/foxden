import { beforeEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { addRecipients, listRecipients } from "@/lib/recipients/service";
import { deriveRecipientToken } from "@/lib/recipients/tokens";
import { createDraft, saveDraft } from "@/lib/responses/drafts";
import HostedRecipientPage from "./[token]/page";
import HostedResumePage from "../e/[token]/page";

const ACTOR = { type: "user", id: "usr_test" } as const;

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  hiddenFields: ["src"],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Your full name", pageId: "p1", prefillable: true, validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Anything else", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

// The token param must never be read server-side (§6's hosted-page rule): whatever the
// route resolved, the page renders the SAME empty client shell. Rendering with a REAL
// token in params proves nothing token- or definition-derived leaks into the HTML.
async function renderWith(page: unknown, token: string): Promise<string> {
  const el = await (page as (p: { params: Promise<{ token: string }> }) => ReactElement | Promise<ReactElement>)({
    params: Promise.resolve({ token }),
  });
  return renderToStaticMarkup(el);
}

describe("hosted /r/{token} and /e/{token} pages", () => {
  beforeEach(resetDb);

  it("serves /r/{token} as an empty client shell: no field labels, no definition JSON, never the token", async () => {
    const { formId } = await importDefinition(def as never, { key: "rleak", name: "Leak Probe R", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode: "otp", singleUse: false, prefill: { name: "Anna" } });
    const [row] = await listRecipients(formId);
    const token = deriveRecipientToken(row.id);

    const html = await renderWith(HostedRecipientPage, token);
    expect(html).toContain("pf-form--loading"); // the shell rendered — and nothing else did
    for (const f of def.fields) expect(html).not.toContain(f.label);
    expect(html).not.toContain("hiddenFields");
    expect(html).not.toContain("schemaVersion");
    expect(html).not.toContain(token);
  });

  it("serves /e/{token} the same way — the resume token and draft answers never appear in the SSR HTML", async () => {
    const { formId } = await importDefinition(def as never, { key: "eleak", name: "Leak Probe E", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "eleak", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await saveDraft(d.resumeToken, { answers: { name: "PROBE_NAME_zq7" }, currentPageId: "p1", updatedAt: new Date().toISOString() });

    const html = await renderWith(HostedResumePage, d.resumeToken);
    expect(html).toContain("pf-form--loading");
    for (const f of def.fields) expect(html).not.toContain(f.label);
    expect(html).not.toContain("hiddenFields");
    expect(html).not.toContain("schemaVersion");
    expect(html).not.toContain(d.resumeToken);
    expect(html).not.toContain("PROBE_NAME_zq7"); // draft answers stay server-side
  });
});
