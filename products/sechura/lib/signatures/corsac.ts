import { originFor } from "@codefox/shared/apps/registry.ts";
import { placeName } from "@codefox/shared/apps/places.ts";
import { corsacClient, CorsacError, CORSAC_ID_SHAPE, type CorsacConnection } from "@codefox/shared/contracts/corsac-api.ts";
import { env } from "@/lib/config/env";

/**
 * With the key of Corsac's Sechura agent (`CORSAC_API_KEY`), never a person's. It reaches the templates
 * the organisation shares in Corsac and the documents it made itself, nothing else.
 */

export const SIGNATURES = placeName("corsac", "Corsac");

export const corsac = corsacClient("sechura", { cache: "no-store" });

/** Null while they are not linked: then nothing of it is drawn. */
export function corsacConnection(): CorsacConnection | null {
  const { CORSAC_API_KEY: apiKey } = env();
  const origin = originFor("corsac", process.env);
  return apiKey && origin ? { origin: new URL(origin).origin, apiKey } : null;
}

/** Corsac decides who may read it. */
export function documentHref(documentId: string | null): string | null {
  const conn = corsacConnection();
  return conn && documentId && CORSAC_ID_SHAPE.test(documentId) ? `${conn.origin}/documents/${documentId}` : null;
}

/** Anything else (no answer, a timeout, a failure of its own) leaves what it did unknown. */
export const saidNo = (e: unknown): e is CorsacError => e instanceof CorsacError && e.status >= 400 && e.status < 500 && e.status !== 429 && !/in flight/i.test(e.title);
