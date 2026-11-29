import { verifyObjectRequest, type ObjectMethod } from "@codefox/shared/storage/library-wire.ts";
import { filesSecret } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { bodyOf } from "@/lib/files/serve";
import { blobStore } from "@/lib/files/store";
import { maxFileBytes } from "@/lib/files/upload";
import { deleteSuiteObject, objectRefusal, putSuiteObject, serveSuiteObject } from "@/lib/integrations/suite/objects";

/**
 * `/api/suite/objects/<key>`: every product's file bytes, kept in Library.
 * Each request names its product in a header, which picks that product's `files:<app>` secret; the signature
 * covers the method, the path, the time and a write's body hash, so a product reaches only its own keys and a
 * signature never carries other bytes. `lib/integrations/suite/objects.ts` does the rest. A refusal is a code,
 * never prose: it lands in the product's log.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function verify(request: Request, method: ObjectMethod) {
  return verifyObjectRequest({ method, path: new URL(request.url).pathname, headers: request.headers, secretFor: (app) => filesSecret(app) });
}

const refuse = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request): Promise<Response> {
  const v = verify(request, "GET");
  if (!v.ok) return refuse(v.code, v.status);
  return serveSuiteObject(getDb(), blobStore(), { app: v.app, key: v.key, request });
}

export async function HEAD(request: Request): Promise<Response> {
  const v = verify(request, "HEAD");
  if (!v.ok) return new Response(null, { status: v.status });
  return serveSuiteObject(getDb(), blobStore(), { app: v.app, key: v.key, request, headOnly: true });
}

export async function PUT(request: Request): Promise<Response> {
  const v = verify(request, "PUT");
  if (!v.ok) return refuse(v.code, v.status);
  const maxBytes = maxFileBytes();
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return objectRefusal("too_large");
  const put = await putSuiteObject(getDb(), blobStore(), { app: v.app, key: v.key, sha256: v.contentSha256!, body: bodyOf(request), maxBytes });
  if (!put.ok) return objectRefusal(put.error);
  return Response.json({ hash: put.hash, size: put.size }, { status: 201, headers: { "cache-control": "no-store" } });
}

export async function DELETE(request: Request): Promise<Response> {
  const v = verify(request, "DELETE");
  if (!v.ok) return refuse(v.code, v.status);
  await deleteSuiteObject(getDb(), { app: v.app, key: v.key });
  return new Response(null, { status: 204 });
}
