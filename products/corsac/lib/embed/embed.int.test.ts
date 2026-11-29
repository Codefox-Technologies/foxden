import { PDFDocument } from "@cantoo/pdf-lib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as signingUrlGET } from "@/app/api/v1/recipients/[id]/signing-url/route";
import { createApiKey } from "@/lib/api/keys";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { apiKeys, documents, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { updateInstanceSettings } from "@/lib/settings";
import { resetEmbedAllowlistCache } from "./allowlist";

/** GET /api/v1/recipients/{id}/signing-url with the embed flag (docs/embedding.md). */

const BASE = "http://localhost/api/v1";
let apiKey: string;
let userId: string;
let recipientId: string;
let token: string;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ask = (query: string) =>
  signingUrlGET(
    new Request(`${BASE}/recipients/${recipientId}/signing-url${query}`, {
      headers: { authorization: `Bearer ${apiKey}` },
    }),
    ctx(recipientId),
  );
const allow = async (origins: string[]) => {
  await updateInstanceSettings(db, { embedAllowedOrigins: origins });
  resetEmbedAllowlistCache();
};

beforeAll(async () => {
  userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `embed-${userId}@test.local`,
    name: "Embed",
    passwordHash: "x",
  });
  ({ key: apiKey } = await createApiKey(db, { label: "embed", createdBy: userId }));
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: userId,
    title: "Embed",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "e.pdf" },
  });
  const rcp = await addRecipient(db, id, { name: "Em Bed", email: `s-${id}@test.local`, role: "signer" });
  await addField(db, id, { recipientId: rcp.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
  await sendDocument(db, id);
  recipientId = rcp.id;
  token = rcp.signingToken!;
});

afterEach(async () => {
  await allow([]);
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, userId));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe("signing-url embed flag", () => {
  it("without the flag the response is the plain link, as before", async () => {
    const res = await ask("");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: `${env().BASE_URL}/sign/${token}` });
  });

  it("embed=true from an allowlisted origin returns a link carrying the embed marker and that origin", async () => {
    await allow(["https://app.example.com"]);
    const res = await ask("?embed=true&return_origin=https%3A%2F%2Fapp.example.com");
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const u = new URL(url);
    expect(u.pathname).toBe(`/sign/${token}`);
    expect(u.searchParams.get("embed")).toBe("1");
    expect(u.searchParams.get("return_origin")).toBe("https://app.example.com");
  });

  it("clickjacking setup: embed=true from a non-allowlisted origin is refused, no link issued", async () => {
    await allow(["https://app.example.com"]);
    const res = await ask("?embed=true&return_origin=https%3A%2F%2Fevil.example.net");
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain(token);
  });

  it("embed=true with an empty allowlist (the default) is refused", async () => {
    const res = await ask("?embed=true&return_origin=https%3A%2F%2Fapp.example.com");
    expect(res.status).toBe(403);
  });

  it("embed=true needs a return_origin that is a bare origin: missing, wildcard and path are 422", async () => {
    await allow(["https://app.example.com"]);
    for (const q of [
      "?embed=true",
      "?embed=true&return_origin=*",
      "?embed=true&return_origin=https%3A%2F%2Fapp.example.com%2Fpage",
    ]) {
      expect((await ask(q)).status, q).toBe(422);
    }
  });

  it("an unknown embed value is 422 rather than silently ignored", async () => {
    expect((await ask("?embed=yes")).status).toBe(422);
  });

  it("the manager setting refuses a wildcard origin outright", async () => {
    await expect(updateInstanceSettings(db, { embedAllowedOrigins: ["*"] })).rejects.toThrow(/not an origin/);
    await expect(updateInstanceSettings(db, { embedAllowedOrigins: ["https://*.example.com"] })).rejects.toThrow();
  });
});
