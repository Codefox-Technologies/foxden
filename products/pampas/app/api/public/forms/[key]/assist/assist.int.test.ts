import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { GRAMMAR_MAX_CHARS } from "@/lib/ai/grammar";
import contact from "@/templates/contact.json";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { mintPasswordProof } from "@/lib/responses/password-gate";

// Force AI "on" for the form and hand the route a stub provider — the int job
// is not connected to Codefox Admin, so without this the route would (correctly) 404. Same
// seam summarise.int.test.ts mocks; here we also stub llmClient(), which the
// route constructs itself.
const complete = vi.hoisted(() => ({ impl: async (): Promise<string> => "Corrected text." }));
const ready = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/ai/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/client")>(),
  aiReadyForForm: async () => ready.value,
  forgetAiReady: () => {},
  llmClient: () => ({ configured: true, provider: "stub", complete: () => complete.impl(), completeDetailed: vi.fn() }),
}));

import { POST } from "./route";

const ORIGIN = "http://localhost:3000";

async function published() {
  const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
}

function post(body: unknown, headers: Record<string, string> = { origin: ORIGIN }) {
  return POST(
    new Request("https://x/api/public/forms/contact/assist", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ key: "contact" }) },
  );
}

describe("public assist route", () => {
  beforeEach(async () => {
    complete.impl = async () => "Corrected text.";
    ready.value = true;
    await resetDb();
  });

  it("returns the model's corrected text for a text field", async () => {
    await published();
    const res = await post({ text: "corect me", fieldType: "long_text" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "Corrected text." });
  });

  it("refuses a disallowed origin before doing any work", async () => {
    await published();
    const res = await post({ text: "hi", fieldType: "long_text" }, {}); // no origin, no same-site
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("origin_not_allowed");
  });

  it("rejects a non-text field type", async () => {
    await published();
    const res = await post({ text: "hi", fieldType: "email" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("assist_unsupported_field");
  });

  // A one-line answer is a name, a company, a job title — not prose. The client
  // stopped offering the button there; the route refuses it too.
  it("rejects short_text", async () => {
    await published();
    const res = await post({ text: "Marco Mendes", fieldType: "short_text" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("assist_unsupported_field");
  });

  it("rejects text past the grammar ceiling", async () => {
    await published();
    const res = await post({ text: "a".repeat(GRAMMAR_MAX_CHARS + 1), fieldType: "long_text" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("too_long");
  });

  // Connected to Admin but Admin has no model for Pampas: the gate says no,
  // and the answer is a clean "not set up", not a retryable 503.
  it("says AI is not set up when the gateway would not serve the call", async () => {
    await published();
    ready.value = false;
    const res = await post({ text: "corect me", fieldType: "long_text" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "ai_unavailable", retry: false });
  });

  // A race: the cached gate said yes, then Admin refused the call itself.
  it("turns an Admin refusal mid-call into the same not-set-up answer", async () => {
    await published();
    complete.impl = async () => { throw new Error("admin_503:provider_not_configured:anthropic"); };
    const res = await post({ text: "corect me", fieldType: "long_text" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "ai_unavailable", retry: false });
  });

  it("keeps a transient provider failure retryable", async () => {
    await published();
    complete.impl = async () => { throw new Error("admin_timeout"); };
    const res = await post({ text: "corect me", fieldType: "long_text" });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("ai_unavailable");
  });

  it("refuses a password-protected form without the respondent's proof, and serves it with one", async () => {
    await published();
    const [form] = await db.update(forms).set({ passwordHash: "$argon2id$stub" }).where(eq(forms.key, "contact")).returning();
    const locked = await post({ text: "corect me", fieldType: "long_text" });
    expect(locked.status).toBe(401);
    expect((await locked.json()).code).toBe("password_required");
    const res = await post({ text: "corect me", fieldType: "long_text", pw: mintPasswordProof(form.id, form.passwordHash!) });
    expect(res.status).toBe(200);
  });

  it("refuses a closed form", async () => {
    await published();
    await db.update(forms).set({ status: "closed" }).where(eq(forms.key, "contact"));
    const res = await post({ text: "corect me", fieldType: "long_text" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("form_closed");
  });

  it("404s a form that doesn't exist", async () => {
    const res = await POST(
      new Request("https://x/api/public/forms/nope/assist", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ text: "hi", fieldType: "long_text" }) }),
      { params: Promise.resolve({ key: "nope" }) },
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("form_not_found");
  });
});
