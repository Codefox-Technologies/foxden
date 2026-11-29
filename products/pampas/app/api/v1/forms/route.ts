import { desc, eq, sql as dsql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { apiGate } from "@/lib/api/gate";
import { encodeCursor, pageParams } from "@codefox/shared/list/cursor";
import { problem, zodProblem } from "@codefox/shared/http/problems";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { slugifyFormKey } from "@/lib/forms/keys";
import { createEmptyForm, DefinitionInvalid, importDefinition } from "@/lib/forms/service";
import { createFormBodySchema } from "./schemas";

/** Raw-body cap for definition-carrying bodies (the admin definition route's 2 MB). */
const BODY_MAX_BYTES = 2 * 1024 * 1024;

/** GET /api/v1/forms — keyset-paginated list, (created_at, id) DESC (plan 9 ruling 6). */
export async function GET(req: Request): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { limit, cursor } = pageParams(new URL(req.url));
  // forms.createdAt is NOT NULL, so a null-keyset cursor is forged, not stale.
  if (cursor === "invalid" || (cursor !== null && cursor.k === null)) {
    return problem(400, "Invalid cursor", undefined, gate.headers);
  }
  // Keyset at MILLISECOND precision (Corsac's listDocuments idiom): cursors
  // round-trip through JS Dates (ms) while Postgres stores microseconds, so
  // ORDER BY and the comparison both use the truncated value — otherwise
  // same-millisecond rows could be skipped between pages. The id tiebreaks.
  const createdMs = dsql`date_trunc('milliseconds', ${forms.createdAt})`;
  const rows = await db
    .select({
      id: forms.id,
      key: forms.key,
      name: forms.name,
      status: forms.status,
      testMode: forms.testMode,
      publishedVersion: formVersions.number,
      createdAt: forms.createdAt,
    })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(cursor ? dsql`(${createdMs}, ${forms.id}) < (${cursor.k}::timestamptz, ${cursor.id})` : undefined)
    .orderBy(desc(createdMs), desc(forms.id))
    .limit(limit + 1); // the extra row decides nextCursor
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit ? encodeCursor({ k: last.createdAt, id: last.id }) : null;
  return Response.json(
    { data: page.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })), nextCursor },
    { headers: gate.headers },
  );
}

/** POST /api/v1/forms — create a form; an inline `definition` imports (strips + reports), none creates empty. */
export async function POST(req: Request): Promise<Response> {
  const gate = await apiGate(req, "readwrite");
  if (gate instanceof Response) return gate;
  const text = await req.text();
  if (text.length > BODY_MAX_BYTES) {
    return problem(413, "Payload too large", `The request body exceeds ${BODY_MAX_BYTES} bytes`, gate.headers);
  }
  let json: unknown;
  try {
    json = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    return problem(400, "Invalid body", "The request body must be JSON", gate.headers);
  }
  const parsed = createFormBodySchema.safeParse(json);
  if (!parsed.success) return zodProblem(parsed.error, gate.headers);
  const { name, definition } = parsed.data;
  const key = parsed.data.key ?? slugifyFormKey(name);
  if (!key) {
    return problem(422, "Validation failed", "A form key could not be derived from the name. Pass `key`", gate.headers);
  }
  const testMode = parsed.data.test_mode ?? false;
  const actor = { type: "apiKey", id: gate.key.id } as const;

  try {
    if (definition !== undefined) {
      const result = await importDefinition(definition, {
        key,
        name,
        testMode,
        dev: env().NODE_ENV === "development",
      });
      await writeAudit(db, {
        actor,
        action: "form.create",
        targetType: "form",
        targetId: result.formId,
        meta: { keyLabel: gate.key.label },
      });
      return Response.json(
        { id: result.formId, key, stripped: result.stripped },
        { status: 201, headers: gate.headers },
      );
    }
    const { formId } = await createEmptyForm({
      name,
      key,
      testMode,
      actor,
      auditMeta: { keyLabel: gate.key.label },
    });
    return Response.json({ id: formId, key, stripped: [] }, { status: 201, headers: gate.headers });
  } catch (e) {
    if (e instanceof DefinitionInvalid) {
      // Paths and codes only — issue messages can quote definition content.
      return problem(422, "Validation failed", "The definition is invalid", gate.headers, {
        code: "definition_invalid",
        issues: e.issues.map((i) => ({ path: i.path, code: i.code })),
      });
    }
    if (isUniqueViolation(e)) {
      return problem(409, "Conflict", "That form key is already in use", gate.headers);
    }
    throw e;
  }
}
