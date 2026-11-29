import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GET as listResponsesRoute } from "./forms/[id]/responses/route";
import { DELETE as deleteResponseRoute, GET as getResponseRoute } from "./forms/[id]/responses/[rid]/route";
import { GET as getSummaryRoute } from "./forms/[id]/summary/route";
import { POST as createExportRoute } from "./forms/[id]/exports/route";
import { GET as getExportRoute } from "./exports/[id]/route";
import { createApiKey } from "@/lib/api/keys";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { auditEvents, responses, users } from "@/lib/db/schema";
import { enqueueCsvExport, runCsvExport } from "@/lib/exports/run";
import { listResponses } from "@/lib/responses/admin";
import { aggregateSummary } from "@/lib/summary/aggregate";
import { summaryStats } from "@/lib/summary/stats";
import { resetDb } from "@/lib/test/db";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";

const BASE = "http://localhost:3000";
const USER_ID = "usr_api_responses_int";

function req(method: string, path: string, token?: string): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function ctx(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

function ctx2(id: string, rid: string): { params: Promise<{ id: string; rid: string }> } {
  return { params: Promise.resolve({ id, rid }) };
}

async function mint(scope: "read" | "readwrite") {
  return createApiKey(db, { label: `responses ${scope}`, createdBy: USER_ID, scope });
}

type ListBody = { data: Array<Record<string, unknown> & { id: string }>; nextCursor: string | null };

describe("/api/v1 responses, summary, exports", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({
      id: USER_ID,
      email: "api-responses@example.test",
      name: "Responses API",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
  });

  it("walks two keyset pages without overlap or gap — same submitted_at, id tiebreaks", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(3);
    // one shared millisecond: ordering must fall entirely to id DESC
    await sql`UPDATE responses SET submitted_at = date_trunc('milliseconds', now()) WHERE form_id = ${formId}`;
    const { key } = await mint("read");

    const first = await listResponsesRoute(req("GET", `/api/v1/forms/${formId}/responses?limit=2`, key), ctx(formId));
    expect(first.status).toBe(200);
    expect(first.headers.get("ratelimit-limit")).toBe("120");
    const page1 = (await first.json()) as ListBody;
    expect(page1.data).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();

    const second = await listResponsesRoute(
      req("GET", `/api/v1/forms/${formId}/responses?limit=2&cursor=${page1.nextCursor}`, key),
      ctx(formId),
    );
    const page2 = (await second.json()) as ListBody;
    expect(page2.data).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const walked = [...page1.data, ...page2.data].map((r) => r.id);
    expect(new Set(walked).size).toBe(3); // no overlap
    expect(new Set(walked)).toEqual(new Set(responseIds)); // no gap
    // id DESC follows the DB text collation (C on the alpine test container,
    // en_US.utf8 in CI), so a JS byte-order sort can't mirror it: the canonical
    // order is what one full page returns, and the walk must reproduce it.
    const all = await listResponsesRoute(req("GET", `/api/v1/forms/${formId}/responses?limit=10`, key), ctx(formId));
    const canonical = ((await all.json()) as ListBody).data.map((r) => r.id);
    expect(walked).toEqual(canonical); // id DESC within the tied millisecond
    // ResponseListRow shape, dates as ISO strings
    expect(page1.data[0]).toMatchObject({
      status: "submitted",
      testMode: false,
      suspectedSpam: false,
      versionNumber: 1,
      verifiedEmail: null,
      deletedAt: null,
      recipientEmail: null,
    });
    expect(page1.data[0].submittedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("filter=spam and verified=no narrow exactly like the dashboard list", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(4);
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${responseIds[0]}`;
    await sql`UPDATE responses SET verified_email = 'v@example.test' WHERE id = ${responseIds[1]}`;
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${responseIds[2]}`;
    const { key } = await mint("read");

    for (const qs of ["filter=spam", "verified=no", "filter=deleted"]) {
      const res = await listResponsesRoute(req("GET", `/api/v1/forms/${formId}/responses?${qs}`, key), ctx(formId));
      expect(res.status).toBe(200);
      const body = (await res.json()) as ListBody;
      const params = new URLSearchParams(qs);
      const dashboard = await listResponses(formId, {
        filter: (params.get("filter") ?? "all") as "all" | "spam" | "deleted",
        verified: (params.get("verified") ?? undefined) as "yes" | "no" | undefined,
      });
      expect(new Set(body.data.map((r) => r.id))).toEqual(new Set(dashboard.map((r) => r.id)));
    }

    // unknown filter values coerce to the defaults, exactly like the dashboard — never a 422
    const coerced = await listResponsesRoute(
      req("GET", `/api/v1/forms/${formId}/responses?filter=bogus&verified=nah&recipient_id=`, key),
      ctx(formId),
    );
    expect(coerced.status).toBe(200);
    const coercedBody = (await coerced.json()) as ListBody;
    const all = await listResponses(formId, { filter: "all" });
    expect(new Set(coercedBody.data.map((r) => r.id))).toEqual(new Set(all.map((r) => r.id)));
  });

  it("the list does NOT filter testMode; the summary passes the form's testMode (plan 8 ruling 5's split)", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(2);
    await sql`UPDATE responses SET test_mode = true WHERE id = ${responseIds[1]}`;
    const { key } = await mint("read");

    const list = await listResponsesRoute(req("GET", `/api/v1/forms/${formId}/responses`, key), ctx(formId));
    const listBody = (await list.json()) as ListBody;
    expect(listBody.data).toHaveLength(2); // test row included — dashboard parity

    const summary = await getSummaryRoute(req("GET", `/api/v1/forms/${formId}/summary`, key), ctx(formId));
    expect(summary.status).toBe(200);
    const summaryBody = (await summary.json()) as {
      questions: Array<{ fieldKey: string; answered: number }>;
      stats: { submitted: number };
    };
    expect(summaryBody.stats.submitted).toBe(1); // the test row is excluded — testMode: form.testMode
    for (const question of summaryBody.questions) expect(question.answered).toBe(1);
  });

  it("q= searches answer text within the form only, capped path with nextCursor null", async () => {
    const a = await seedPublishedFormWithResponses(2, { notes: ["needle-alpha here", "plain"] });
    const b = await seedPublishedFormWithResponses(1, { notes: ["needle-beta here"] });
    const { key } = await mint("read");

    const res = await listResponsesRoute(req("GET", `/api/v1/forms/${a.formId}/responses?q=needle`, key), ctx(a.formId));
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListBody;
    expect(body.data.map((r) => r.id)).toEqual([a.responseIds[0]]);
    expect(body.nextCursor).toBeNull();
    // never another form's rows
    expect(body.data.some((r) => r.id === b.responseIds[0])).toBe(false);
  });

  it("q= keeps filter, verified and recipient_id, as the list does", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(3, { notes: ["needle one", "needle two", "needle three"] });
    await sql`UPDATE responses SET suspected_spam = true, verified_email = 'v@example.test' WHERE id = ${responseIds[0]}`;
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${responseIds[2]}`;
    const { key } = await mint("read");
    const search = async (qs: string) => {
      const res = await listResponsesRoute(req("GET", `/api/v1/forms/${formId}/responses?q=needle&${qs}`, key), ctx(formId));
      expect(res.status).toBe(200);
      return ((await res.json()) as ListBody).data.map((r) => r.id);
    };

    expect(await search("filter=spam")).toEqual([responseIds[0]]);
    expect(await search("verified=no")).toEqual([responseIds[1]]);
    expect(await search("filter=deleted")).toEqual([responseIds[2]]);
    expect(await search("recipient_id=rcp_nobody")).toEqual([]);
  });

  it("an undecodable cursor and a forged null-keyset cursor → 400 problems", async () => {
    const { formId } = await seedPublishedFormWithResponses(1);
    const { key } = await mint("read");

    const undecodable = await listResponsesRoute(
      req("GET", `/api/v1/forms/${formId}/responses?cursor=%25nope`, key),
      ctx(formId),
    );
    expect(undecodable.status).toBe(400);
    expect(undecodable.headers.get("content-type")).toBe("application/problem+json");

    const nullKeyset = Buffer.from(JSON.stringify({ k: null, id: "rsp_x" })).toString("base64url");
    const forged = await listResponsesRoute(
      req("GET", `/api/v1/forms/${formId}/responses?cursor=${nullKeyset}`, key),
      ctx(formId),
    );
    expect(forged.status).toBe(400);
  });

  it("the list 404s on an unknown form id", async () => {
    const { key } = await mint("read");
    const res = await listResponsesRoute(req("GET", "/api/v1/forms/frm_missing/responses", key), ctx("frm_missing"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("detail: labelled answers, ISO dates, no definition, no token material", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(1, { notes: ["hello detail"] });
    const { key } = await mint("read");

    const res = await getResponseRoute(req("GET", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      response: Record<string, unknown>;
      answers: Array<{ fieldKey: string; label: string; text: string | null }>;
      revisions: unknown[];
      recipient: unknown;
    };
    expect(body.response).toMatchObject({
      id: responseIds[0],
      status: "submitted",
      versionNumber: 1,
      deletedAt: null,
    });
    expect(body.response.submittedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.answers).toEqual([
      { fieldKey: "mood", label: "Mood", pageId: "p1", text: "Good" },
      { fieldKey: "note", label: "Note", pageId: "p1", text: "hello detail" },
    ]);
    expect(body.revisions).toEqual([]);
    expect(body.recipient).toBeNull();
    expect(body).not.toHaveProperty("definition"); // GET /forms/{id} carries the definition, not the detail
    expect(text).not.toContain("factory-"); // the fixture's resume token hash never serializes
  });

  it("detail and DELETE 404 uniformly — wrong form id and unknown rid are the same missing", async () => {
    const a = await seedPublishedFormWithResponses(1);
    const b = await seedPublishedFormWithResponses(1);
    const { key } = await mint("readwrite");

    const results = await Promise.all([
      getResponseRoute(req("GET", `/api/v1/forms/${a.formId}/responses/${b.responseIds[0]}`, key), ctx2(a.formId, b.responseIds[0])),
      getResponseRoute(req("GET", `/api/v1/forms/${a.formId}/responses/rsp_missing`, key), ctx2(a.formId, "rsp_missing")),
      deleteResponseRoute(req("DELETE", `/api/v1/forms/${a.formId}/responses/${b.responseIds[0]}`, key), ctx2(a.formId, b.responseIds[0])),
    ]);
    const bodies = [];
    for (const res of results) {
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      bodies.push(await res.json());
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    // the cross-form DELETE attempt tombstoned nothing
    const [row] = await db.select().from(responses).where(eq(responses.id, b.responseIds[0]));
    expect(row.deletedAt).toBeNull();
  });

  it("a DELETE of an unknown response gives its destructive token back", async () => {
    const { formId } = await seedPublishedFormWithResponses(1);
    const { key } = await mint("readwrite");
    const miss = () => deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/rsp_missing`, key), ctx2(formId, "rsp_missing"));
    const first = await miss();
    const second = await miss();
    expect(first.status).toBe(404);
    expect(second.status).toBe(404);
    expect(second.headers.get("ratelimit-remaining")).toBe(first.headers.get("ratelimit-remaining"));
  });

  it("DELETE tombstones on the destructive bucket, audits the apiKey actor, idempotent second call", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(1);
    const { id: keyId, key } = await mint("readwrite");

    const res = await deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
    expect(res.status).toBe(200);
    expect(res.headers.get("ratelimit-limit")).toBe("20"); // api_destructive, not api
    expect(await res.json()).toEqual({ ok: true, alreadyDeleted: false });

    const [row] = await db.select().from(responses).where(eq(responses.id, responseIds[0]));
    expect(row.deletedAt).not.toBeNull();

    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "response.delete"));
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);

    const again = await deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
    expect(await again.json()).toEqual({ ok: true, alreadyDeleted: true });
    expect(await db.select().from(auditEvents).where(eq(auditEvents.action, "response.delete"))).toHaveLength(1);
  });

  it("a read key cannot DELETE — 403 problem", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(1);
    const { key } = await mint("read");
    const res = await deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
    expect(res.status).toBe(403);
    const [row] = await db.select().from(responses).where(eq(responses.id, responseIds[0]));
    expect(row.deletedAt).toBeNull();
  });

  it("the destructive bucket trips at 20 deletes per hour", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(1);
    const { key } = await mint("readwrite");

    // call 1 deletes for real; calls 2..20 burn the bucket on the idempotent
    // repeat (a 200 spends its token; only a 404 miss gives it back)
    for (let i = 0; i < 20; i++) {
      const res = await deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
      expect(res.status).toBe(200);
    }
    const tripped = await deleteResponseRoute(req("DELETE", `/api/v1/forms/${formId}/responses/${responseIds[0]}`, key), ctx2(formId, responseIds[0]));
    expect(tripped.status).toBe(429);
    expect(tripped.headers.get("retry-after")).toBeTruthy();
    expect(tripped.headers.get("content-type")).toBe("application/problem+json");
    expect(await tripped.json()).toMatchObject({
      type: "about:blank",
      title: "Too many requests",
      status: 429,
      code: "rate_limited",
    });
  });

  it("summary returns the same numbers the dashboard computes", async () => {
    const { formId } = await seedPublishedFormWithResponses(5, {
      notes: ["one", "two", "three", "four", "five"],
    });
    const { key } = await mint("read");

    const res = await getSummaryRoute(req("GET", `/api/v1/forms/${formId}/summary`, key), ctx(formId));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { questions: unknown; stats: unknown };
    const [questions, stats] = await Promise.all([
      aggregateSummary(formId, { filter: "all" }, { testMode: false }),
      summaryStats(formId, { filter: "all" }, { testMode: false }),
    ]);
    expect(body.questions).toEqual(JSON.parse(JSON.stringify(questions)));
    expect(body.stats).toEqual(JSON.parse(JSON.stringify(stats)));
    // sanity on the fixture: 5 submitted, 3 Good / 2 Bad
    expect((body.stats as { submitted: number }).submitted).toBe(5);
    const mood = (body.questions as Array<{ fieldKey: string; buckets: Array<{ id: string; count: number }> }>).find((q) => q.fieldKey === "mood");
    expect(mood?.buckets.find((b) => b.id === "o_good")?.count).toBe(3);
  });

  it("summary honours the filter params and 404s on an unknown form", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(2);
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${responseIds[0]}`;
    const { key } = await mint("read");

    const res = await getSummaryRoute(req("GET", `/api/v1/forms/${formId}/summary?filter=spam`, key), ctx(formId));
    const body = (await res.json()) as { stats: { submitted: number } };
    expect(body.stats.submitted).toBe(1);

    const missing = await getSummaryRoute(req("GET", "/api/v1/forms/frm_missing/summary", key), ctx("frm_missing"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toBe("application/problem+json");
  });

  it("export round-trip: POST 202 pending → job runs → GET done with a signed URL that downloads the CSV", async () => {
    const { formId } = await seedPublishedFormWithResponses(2, { notes: ["export me", "and me"] });
    const { key } = await mint("read");

    const created = await createExportRoute(req("POST", `/api/v1/forms/${formId}/exports`, key), ctx(formId));
    expect(created.status).toBe(202);
    const { id: exportId, status } = (await created.json()) as { id: string; status: string };
    expect(status).toBe("pending");
    expect(exportId).toMatch(/^exp_/);

    const pending = await getExportRoute(req("GET", `/api/v1/exports/${exportId}`, key), ctx(exportId));
    expect(pending.status).toBe(200);
    expect(await pending.json()).toEqual({ id: exportId, status: "pending", url: null, expiresAt: null });

    await runCsvExport(exportId);

    const done = await getExportRoute(req("GET", `/api/v1/exports/${exportId}`, key), ctx(exportId));
    const doneBody = (await done.json()) as { id: string; status: string; url: string | null; expiresAt: string | null };
    expect(doneBody.status).toBe("done");
    expect(doneBody.url).toContain(`${env().BASE_URL}/api/v1/exports/${exportId}?`);
    expect(doneBody.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // the signed URL downloads without a bearer — the sig is the authorization
    const download = await getExportRoute(new Request(doneBody.url as string), ctx(exportId));
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("text/csv");
    const csv = await download.text();
    expect(csv).toContain("Response ID");
    expect(csv).toContain("export me");

    // a tampered sig → uniform 404
    const tamperedUrl = new URL(doneBody.url as string);
    tamperedUrl.searchParams.set("sig", "AAAA");
    const tampered = await getExportRoute(new Request(tamperedUrl.toString()), ctx(exportId));
    expect(tampered.status).toBe(404);

    // the status view itself still needs a key
    const anonymous = await getExportRoute(req("GET", `/api/v1/exports/${exportId}`), ctx(exportId));
    expect(anonymous.status).toBe(401);
  });

  it("a key-initiated export audits the apiKey actor; a bare enqueue stays the system actor", async () => {
    const { formId } = await seedPublishedFormWithResponses(1);
    const { id: keyId, key } = await mint("read");

    const created = await createExportRoute(req("POST", `/api/v1/forms/${formId}/exports`, key), ctx(formId));
    expect(created.status).toBe(202);
    const audits = await db.select().from(auditEvents).where(eq(auditEvents.action, "export.request"));
    expect(audits).toHaveLength(1);
    expect(audits[0].actorType).toBe("apiKey");
    expect(audits[0].actorId).toBe(keyId);
    expect(audits[0].meta).toEqual({ kind: "csv", keyLabel: "responses read" });

    // every pre-existing caller passes nothing — byte-for-byte the old audit
    await enqueueCsvExport(formId);
    const after = await db.select().from(auditEvents).where(eq(auditEvents.action, "export.request"));
    expect(after).toHaveLength(2);
    const bare = after.find((a) => a.id !== audits[0].id);
    expect(bare?.actorType).toBe("system");
    expect(bare?.actorId).toBeNull();
    expect(bare?.meta).toEqual({ kind: "csv" });
  });

  it("export POST 404s on an unknown form; export GET 404s on an unknown id", async () => {
    const { key } = await mint("read");
    const post = await createExportRoute(req("POST", "/api/v1/forms/frm_missing/exports", key), ctx("frm_missing"));
    expect(post.status).toBe(404);
    const get = await getExportRoute(req("GET", "/api/v1/exports/exp_missing", key), ctx("exp_missing"));
    expect(get.status).toBe(404);
    expect(get.headers.get("content-type")).toBe("application/problem+json");
  });
});
