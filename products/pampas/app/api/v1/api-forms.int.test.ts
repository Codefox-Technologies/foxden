import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as listForms, POST as createForm } from "./forms/route";
import { GET as getForm } from "./forms/[id]/route";
import { PUT as putDefinition } from "./forms/[id]/definition/route";
import { POST as postPublish } from "./forms/[id]/publish/route";
import { POST as postUnpublish } from "./forms/[id]/unpublish/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { auditEvents, forms, users } from "@/lib/db/schema";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { resetDb } from "@/lib/test/db";
import contact from "../../../templates/contact.json";

const BASE = "http://localhost:3000";
const USER_ID = "usr_api_forms_int";

function req(method: string, path: string, token: string, body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function ctx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

async function mint(scope: "read" | "readwrite") {
  return createApiKey(db, { label: `forms ${scope}`, createdBy: USER_ID, scope });
}

const RETENTION = { retention: { responseDays: 365, fileDays: 365 } };

async function auditRow(action: string) {
  const rows = await db.select().from(auditEvents).where(eq(auditEvents.action, action));
  return rows;
}

describe("/api/v1/forms", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({
      id: USER_ID,
      email: "api-forms@example.test",
      name: "Forms API",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
  });

  it("a read key lists forms — FormSummary shape, RateLimit headers on the 200", async () => {
    const alpha = await importDefinition(contact, { key: "alpha", name: "Alpha", dev: true });
    const beta = await importDefinition(contact, { key: "beta", name: "Beta", dev: true });
    await publishForm(beta.formId, { type: "system" }, RETENTION);
    const { key } = await mint("read");

    const res = await listForms(req("GET", "/api/v1/forms", key));
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    expect(Number(res.headers.get("ratelimit-remaining"))).toBeLessThanOrEqual(119);
    expect(res.headers.get("ratelimit-reset")).toBeTruthy();
    const body = (await res.json()) as {
      data: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    expect(body.nextCursor).toBeNull();
    expect(body.data).toHaveLength(2);
    // (created_at, id) DESC — beta was created second, so it leads.
    expect(body.data[0]).toEqual({
      id: beta.formId,
      key: "beta",
      name: "Beta",
      status: "published",
      testMode: false,
      publishedVersion: 1,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(body.data[1]).toMatchObject({ id: alpha.formId, status: "draft", publishedVersion: null });
  });

  it("paginates by keyset cursor", async () => {
    const a = await importDefinition(contact, { key: "page_a", name: "A", dev: true });
    const b = await importDefinition(contact, { key: "page_b", name: "B", dev: true });
    const { key } = await mint("read");

    const first = await listForms(req("GET", "/api/v1/forms?limit=1", key));
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as { data: Array<{ id: string }>; nextCursor: string | null };
    expect(page1.data).toHaveLength(1);
    expect(page1.nextCursor).toBeTruthy();

    const second = await listForms(req("GET", `/api/v1/forms?limit=1&cursor=${page1.nextCursor}`, key));
    const page2 = (await second.json()) as { data: Array<{ id: string }>; nextCursor: string | null };
    expect(page2.data).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([page1.data[0].id, page2.data[0].id])).toEqual(new Set([a.formId, b.formId]));
  });

  it("an undecodable cursor → 400 problem", async () => {
    const { key } = await mint("read");
    const res = await listForms(req("GET", "/api/v1/forms?cursor=%25not-base64", key));
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("a read key POSTing → 403 problem", async () => {
    const { key } = await mint("read");
    const res = await createForm(req("POST", "/api/v1/forms", key, { name: "Nope" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(((await res.json()) as { title: string }).title).toBe("Forbidden");
  });

  it("a readwrite key creates with test_mode and an inline definition; audit actor is the apiKey", async () => {
    const { id: keyId, key } = await mint("readwrite");
    const res = await createForm(
      req("POST", "/api/v1/forms", key, {
        name: "Api Form",
        key: "api_made",
        test_mode: true,
        definition: contact,
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("ratelimit-limit")).toBe("120");
    const body = (await res.json()) as { id: string; key: string; stripped: string[] };
    expect(body.key).toBe("api_made");
    expect(body.stripped).toEqual([]);

    const [row] = await db.select().from(forms).where(eq(forms.id, body.id));
    expect(row.testMode).toBe(true);
    expect(row.status).toBe("draft");

    const audits = await auditRow("form.create");
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);
    expect(audits[0].meta.keyLabel).toBe("forms readwrite");
  });

  it("creates an empty form when no definition is given, deriving the key from the name", async () => {
    const { id: keyId, key } = await mint("readwrite");
    const res = await createForm(req("POST", "/api/v1/forms", key, { name: "Empty Form" }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; key: string; stripped: string[] };
    expect(body.key).toBe("empty_form");
    expect(body.stripped).toEqual([]);

    const [row] = await db.select().from(forms).where(eq(forms.id, body.id));
    expect(row.testMode).toBe(false);
    expect(row.definitionRevision).toBe(1);
    expect(row.createdBy).toBeNull();

    const audits = await auditRow("form.create");
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);
    expect(audits[0].meta.keyLabel).toBe("forms readwrite");
  });

  it("409 problem on a form-key collision", async () => {
    const { key } = await mint("readwrite");
    const first = await createForm(req("POST", "/api/v1/forms", key, { name: "One", key: "dupe" }));
    expect(first.status).toBe(201);
    const res = await createForm(req("POST", "/api/v1/forms", key, { name: "Two", key: "dupe" }));
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("create with an invalid definition → 422 problem carrying issue paths, never content", async () => {
    const { key } = await mint("readwrite");
    const poisoned = {
      ...contact,
      fields: [{ ...contact.fields[0], label: "SENTINEL_DO_NOT_ECHO", pageId: "nope" }],
    };
    const res = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Bad", key: "bad_def", definition: poisoned }),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const text = await res.text();
    const body = JSON.parse(text) as { code: string; issues: Array<{ path: string; code: string }> };
    expect(body.code).toBe("definition_invalid");
    expect(body.issues.some((i) => i.path.includes("pageId"))).toBe(true);
    expect(text).not.toContain("SENTINEL_DO_NOT_ECHO");
    expect(text).not.toContain("nope");
  });

  it("a malformed JSON body → 400 problem", async () => {
    const { key } = await mint("readwrite");
    const res = await createForm(
      new Request(`${BASE}/api/v1/forms`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: "{not json",
      }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("GET /forms/{id} → FormSummary + workingDefinition + definitionRevision", async () => {
    const { key: rw } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", rw, { name: "Detail", key: "detail", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };
    const { key } = await mint("read");

    const res = await getForm(req("GET", `/api/v1/forms/${id}`, key), ctx(id));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      id,
      key: "detail",
      name: "Detail",
      status: "draft",
      testMode: false,
      publishedVersion: null,
      definitionRevision: 1,
    });
    expect((body.workingDefinition as { fields: unknown[] }).fields).toHaveLength(contact.fields.length);
  });

  it("definition PUT bumps the revision; a stale revision → 409 revision_conflict", async () => {
    const { key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Rev", key: "rev", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };

    const ok = await putDefinition(
      req("PUT", `/api/v1/forms/${id}/definition`, key, { definition: contact, revision: 1 }),
      ctx(id),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ revision: 2, cssReport: [] });

    const stale = await putDefinition(
      req("PUT", `/api/v1/forms/${id}/definition`, key, { definition: contact, revision: 1 }),
      ctx(id),
    );
    expect(stale.status).toBe(409);
    expect(stale.headers.get("content-type")).toBe("application/problem+json");
    expect(((await stale.json()) as { code: string }).code).toBe("revision_conflict");

    // The save is audited under the key; the refused one is not.
    const audits = await auditRow("form.definition_update");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: "apiKey", targetType: "form", targetId: id });
    expect(audits[0].meta).toEqual({
      revision: 2,
      fields: contact.fields.length,
      fieldsAdded: 0,
      fieldsRemoved: 0,
      pages: contact.pages.length,
      keyLabel: "forms readwrite",
    });
  });

  it("definition PUT with a revision outside int4 → 422, never a 500", async () => {
    const { key } = await mint("readwrite");
    const created = await createForm(req("POST", "/api/v1/forms", key, { name: "Big", key: "big_rev", definition: contact }));
    const { id } = (await created.json()) as { id: string };
    for (const revision of [3_000_000_000, 0]) {
      const res = await putDefinition(req("PUT", `/api/v1/forms/${id}/definition`, key, { definition: contact, revision }), ctx(id));
      expect(res.status).toBe(422);
    }
  });

  it("an unpublish of an unknown form gives its destructive token back", async () => {
    const { key } = await mint("readwrite");
    const missing = "frm_does_not_exist";
    const first = await postUnpublish(req("POST", `/api/v1/forms/${missing}/unpublish`, key), ctx(missing));
    const second = await postUnpublish(req("POST", `/api/v1/forms/${missing}/unpublish`, key), ctx(missing));
    expect(first.status).toBe(404);
    expect(second.status).toBe(404);
    expect(second.headers.get("ratelimit-remaining")).toBe(first.headers.get("ratelimit-remaining"));
  });

  it("definition PUT with an invalid definition → 422 with issue paths, no content echo", async () => {
    const { key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Inv", key: "inv", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };
    const poisoned = {
      ...contact,
      fields: [{ ...contact.fields[0], label: "SENTINEL_DO_NOT_ECHO", pageId: "nope" }],
    };
    const res = await putDefinition(
      req("PUT", `/api/v1/forms/${id}/definition`, key, { definition: poisoned, revision: 1 }),
      ctx(id),
    );
    expect(res.status).toBe(422);
    const text = await res.text();
    const body = JSON.parse(text) as { code: string; issues: Array<{ path: string }> };
    expect(body.code).toBe("definition_invalid");
    expect(body.issues.some((i) => i.path.includes("pageId"))).toBe(true);
    expect(text).not.toContain("SENTINEL_DO_NOT_ECHO");
  });

  it("publish without retention → 422 retention_required, body optional", async () => {
    const { key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Pub", key: "pub", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };

    const withEmptyBody = await postPublish(
      req("POST", `/api/v1/forms/${id}/publish`, key, {}),
      ctx(id),
    );
    expect(withEmptyBody.status).toBe(422);
    expect(((await withEmptyBody.json()) as { code: string }).code).toBe("retention_required");

    const withNoBody = await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key), ctx(id));
    expect(withNoBody.status).toBe(422);
    expect(((await withNoBody.json()) as { code: string }).code).toBe("retention_required");
  });

  it("publish with retention → version 1, audited as the apiKey", async () => {
    const { id: keyId, key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Live", key: "live", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };

    const res = await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key, RETENTION), ctx(id));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { versionId: string; number: number };
    expect(body.number).toBe(1);
    expect(body.versionId).toMatch(/^ver_/);

    const [row] = await db.select().from(forms).where(eq(forms.id, id));
    expect(row.status).toBe("published");
    const audits = await auditRow("form.publish");
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);
  });

  it("publish with a stale revision → 409 draft_changed and nothing goes live; current or absent revision publishes", async () => {
    const { key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Rev", key: "rev", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };
    const [row0] = await db.select().from(forms).where(eq(forms.id, id));
    const reviewed = row0.definitionRevision;

    // A save lands after the review.
    await db.update(forms).set({ definitionRevision: reviewed + 1 }).where(eq(forms.id, id));

    const stale = await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key, { ...RETENTION, revision: reviewed }), ctx(id));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "draft_changed" });
    const [row1] = await db.select().from(forms).where(eq(forms.id, id));
    expect(row1.status).toBe("draft");
    expect(row1.publishedVersionId).toBeNull();

    const current = await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key, { ...RETENTION, revision: reviewed + 1 }), ctx(id));
    expect(current.status).toBe(200);
    // No revision at all stays valid (backward compatible).
    const bare = await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key, RETENTION), ctx(id));
    expect(bare.status).toBe(200);
    expect(((await bare.json()) as { number: number }).number).toBe(2);
  });

  it("unpublish closes the form on the destructive bucket and audits", async () => {
    const { id: keyId, key } = await mint("readwrite");
    const created = await createForm(
      req("POST", "/api/v1/forms", key, { name: "Close", key: "close", definition: contact }),
    );
    const { id } = (await created.json()) as { id: string };
    await postPublish(req("POST", `/api/v1/forms/${id}/publish`, key, RETENTION), ctx(id));

    const res = await postUnpublish(req("POST", `/api/v1/forms/${id}/unpublish`, key), ctx(id));
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("20"); // api_destructive, not api
    expect(await res.json()).toEqual({ ok: true });

    const [row] = await db.select().from(forms).where(eq(forms.id, id));
    expect(row.status).toBe("closed");
    const audits = await auditRow("form.unpublish");
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);
  });

  it("an unknown form id → one uniform 404 problem for the GET and every mutation", async () => {
    const { key } = await mint("readwrite");
    const missing = "frm_does_not_exist";
    const responses = await Promise.all([
      getForm(req("GET", `/api/v1/forms/${missing}`, key), ctx(missing)),
      putDefinition(
        req("PUT", `/api/v1/forms/${missing}/definition`, key, { definition: contact, revision: 1 }),
        ctx(missing),
      ),
      postPublish(req("POST", `/api/v1/forms/${missing}/publish`, key, RETENTION), ctx(missing)),
      postUnpublish(req("POST", `/api/v1/forms/${missing}/unpublish`, key), ctx(missing)),
    ]);
    const bodies = [];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      bodies.push(await res.json());
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });
});
