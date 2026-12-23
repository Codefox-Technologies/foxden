import { serializeCookie, sessionCookieOptions } from "@codefox/shared/auth/session-cookie.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { readCookie } from "@codefox/shared/http/cookies.ts";
import { decideAccess } from "@/lib/access/feed";
import type { KeyActor, StaffUser } from "@/lib/auth/types";
import { resolveSession } from "@/lib/auth/service";
import { config } from "@/lib/config";
import { getDatabase, type Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { resolveVisitorSession } from "@/lib/domain/visitor";
import { isSuiteBearer, resolveSuiteActor } from "@/lib/mcp/suite-auth";

export const STAFF_COOKIE = "communications_session";
export const VISITOR_COOKIE = "communications_visitor";
export const PROBE_COOKIE = "communications_probe";
const EMBEDDED_HEADER = "X-Communications-Embedded";

// A request from the embedded frames says so; the cookies set in reply must survive a cross-site iframe.
export function embeddedRequest(request: Request): boolean {
  return request.headers.get(EMBEDDED_HEADER) === "1";
}

export function secureCookies(): boolean {
  return new URL(config().BASE_URL).protocol === "https:";
}

/**
 * Expires with the 8-hour session rather than the suite's 400-day horizon, since this product's sessions
 * never roll forward.
 */
export function staffSessionCookie(token: string, expiresAt: Date): string {
  return serializeCookie(STAFF_COOKIE, token, { ...sessionCookieOptions(secureCookies()), expires: expiresAt });
}

export function clearedStaffSessionCookie(): string {
  return serializeCookie(STAFF_COOKIE, "", { ...sessionCookieOptions(secureCookies()), expires: new Date(0), maxAge: 0 });
}

// The visitor-side cookies (visitor session, probe), whose partitioned variant has no suite equivalent.
export function setCookie(name: string, value: string, expiresAt?: Date, options: { partitioned?: boolean } = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "HttpOnly", "Path=/"];
  // SameSite=None needs Secure; Partitioned (CHIPS) needs both. Browsers accept Secure over http only on loopback.
  if (options.partitioned) parts.push("SameSite=None", "Secure", "Partitioned");
  else parts.push("SameSite=Lax");
  if (expiresAt) parts.push(`Expires=${expiresAt.toUTCString()}`);
  if (!options.partitioned && secureCookies()) parts.push("Secure");
  return parts.join("; ");
}

function clearCookie(name: string, options: { partitioned?: boolean } = {}): string {
  return setCookie(name, "", new Date(0), options) + "; Max-Age=0";
}

// The frames' visitor cookie is partitioned and the hosted page's is not, under one name. Where the embedding page is
// same-site with this app the browser keeps and sends both, and visitorToken reads the older. So each set expires the
// other variant, and does it first: a browser that ignores Partitioned holds the two as one cookie, and the set must
// be the last word.
export function visitorCookies(token: string, expiresAt: Date, partitioned: boolean): [string, string][] {
  return [
    ["set-cookie", clearCookie(VISITOR_COOKIE, { partitioned: !partitioned })],
    ["set-cookie", setCookie(VISITOR_COOKIE, token, expiresAt, { partitioned })],
  ];
}

export function staffToken(request: Request): string | null {
  return readCookie(request, STAFF_COOKIE);
}

export function hasProbeCookie(request: Request): boolean {
  return readCookie(request, PROBE_COOKIE) === "1";
}

function bearerToken(request: Request): string | null {
  const match = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{20,128})$/);
  return match ? match[1]! : null;
}

// The cookie is the carrier when the browser holds it; a bearer token is the fallback the widget stores first-party.
// An empty cookie value is no credential: it falls through to the bearer, the way visitorCarrier reads it.
export function visitorToken(request: Request): string | null {
  return readCookie(request, VISITOR_COOKIE) || bearerToken(request);
}

// Which carrier supplied the credential, read the same way visitorToken reads it (the cookie wins). A restart
// answers with a fresh token in the body only for a bearer, the mode whose store the widget can rewrite.
export function visitorCarrier(request: Request): "cookie" | "bearer" | null {
  if (readCookie(request, VISITOR_COOKIE)) return "cookie";
  return bearerToken(request) ? "bearer" : null;
}

/**
 * Without this a session would outlive a revoked grant by up to 8 hours.
 * 401 rather than 403 on purpose: the workspace sends a person to sign in again on a 401, and Admin then
 * answers `no_grant`.
 */
async function requireGrantedAccess(userId: string): Promise<void> {
  const decision = await decideAccess(userId);
  if (decision.wouldDeny) {
    // The user id, never the address: this line is frequent and needs no PII in it.
    console.warn(`[access] ${decision.allow ? "would deny" : "denying"} ${userId}: ${decision.reason}`);
  }
  if (!decision.allow) {
    throw new AppError("auth.access_revoked", 401, "Your access to this workspace was withdrawn in Foxden Admin.");
  }
}

export async function sessionStaff(token: string | undefined, db: Database = getDatabase()): Promise<StaffUser | null> {
  const actor = token ? await resolveSession(db, token) : null;
  if (!actor) return null;
  return (await decideAccess(actor.id)).allow ? actor : null;
}

export async function requireStaff(request: Request, db: Database = getDatabase(), guardRequired = false): Promise<StaffUser> {
  const token = staffToken(request);
  const actor = token ? await resolveSession(db, token) : null;
  if (!actor) throw new AppError("auth.unauthenticated", 401, "Authentication is required.");
  const expected = request.headers.get("X-Communications-User");
  if ((guardRequired || expected !== null) && expected !== actor.id) {
    throw new AppError("staff_session_changed", 409, "Your signed-in account changed. Refresh the workspace before continuing.");
  }
  await requireGrantedAccess(actor.id);
  return actor;
}

/** Staff routes gated to administrators only (staff management, widget settings). */
export async function requireStaffAdmin(request: Request, db: Database = getDatabase(), guardRequired = false): Promise<StaffUser> {
  const actor = await requireStaff(request, db, guardRequired);
  if (actor.role !== "admin") throw new AppError("auth.forbidden", 403, "Only managers can change staff.");
  return actor;
}

export async function requireGatewayActor(request: Request, db: Database = getDatabase()): Promise<KeyActor> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];
  const actor = bearer && isSuiteBearer(bearer) ? await resolveSuiteActor(db, bearer) : null;
  if (!actor) throw new AppError("auth.unauthenticated", 401, "A valid Codefox gateway token is required.");
  await requireGrantedAccess(actor.id);
  return actor;
}

export async function requireVisitor(
  request: Request,
  inboxSlug: string,
  db: Database = getDatabase(),
  guardRequired = false,
): Promise<{ token: string; digest: string }> {
  const token = visitorToken(request);
  const session = token ? await resolveVisitorSession(db, token) : null;
  if (!token || !session) throw new AppError("visitor_session_required", 401, "A visitor session is required.");
  const expected = request.headers.get("X-Communications-Visitor");
  if (session.inboxSlug !== inboxSlug || ((guardRequired || expected !== null) && expected !== session.sessionId)) {
    throw new AppError("visitor_session_changed", 409, "The visitor session changed. Reconnect before continuing.");
  }
  return { token, digest: sha256Hex(token) };
}
