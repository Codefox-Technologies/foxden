import { beforeAll, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/documents/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** An uploaded document can name the record it was made for, as one made from a template does: a quote's deal. */
let key: string;
let pdf: Uint8Array<ArrayBuffer>;

beforeAll(async () => {
  const made = await PDFDocument.create();
  made.addPage([612, 792]);
  pdf = new Uint8Array(await made.save());
  const owner = newId("usr");
  await db.insert(users).values({ id: owner, email: `${owner}@source.test`, name: "Olu", role: "member", kind: "person" });
  key = (await createApiKey(db, { label: "Customers", createdBy: owner })).key;
});

async function upload(source: Record<string, string>) {
  const body = new FormData();
  body.set("title", "Quote 2");
  body.set("file", new File([pdf], "quote-2.pdf", { type: "application/pdf" }));
  for (const [name, value] of Object.entries(source)) body.set(name, value);
  const res = await POST(new Request("http://localhost/api/v1/documents", { method: "POST", headers: { authorization: `Bearer ${key}` }, body }));
  const answer = (await res.json()) as { id: string };
  const [row] = res.status === 201 ? await db.select().from(documents).where(eq(documents.id, answer.id)) : [];
  return { status: res.status, source: row ? [row.sourceApp, row.sourceKind, row.sourceId] : null };
}

it("keeps the record it was made for, and none when none is given", async () => {
  expect(await upload({ source_app: "fennec", source_kind: "deal", source_id: "dl_1" })).toEqual({ status: 201, source: ["fennec", "deal", "dl_1"] });
  expect(await upload({})).toEqual({ status: 201, source: [null, null, null] });
});

it("refuses half a record, and one no app has", async () => {
  expect((await upload({ source_app: "fennec" })).status).toBe(422);
  expect((await upload({ source_app: "elsewhere", source_kind: "deal", source_id: "dl_1" })).status).toBe(422);
});
