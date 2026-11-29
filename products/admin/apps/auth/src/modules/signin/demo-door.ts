import { eq, sql } from "drizzle-orm";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { identities } from "@/db/schema";
import { clientIp, limiterKey, rateLimiter } from "@/modules/device/rate-limit";
import { findByEmail, type IdentityRow } from "@/modules/identities/service";
import { getOrg } from "@/modules/orgs/service";
import type { HeaderBag } from "@codefox/shared/http/client-ip.ts";

/**
 * The playground's "Enter the demo" door: the shared, seeded demo of the whole suite
 * (`products/cloud/playground/suite.compose.yml`) lets anybody in as its one demo person, so a visitor
 * meets every product connected, with no account. On only while `ADMIN_DEMO_SIGNIN_EMAIL` names that
 * person. Whoever is signed in as that person is the demo's visitor (`isDemoVisitor`): the console shows them
 * the workspace (Home, People, Company, product access, Activity, assistants) and keeps the box itself off
 * (its memory, disk and uptime, the setup to-do list, and every form that changes sign-in, email, AI keys,
 * products or the server; `maySetUp`). Every visitor shares the one demo, so they also may not suspend people
 * or point the suite's events at a URL, and over MCP every write refuses them unless the tool is marked
 * harmless (`demoMayUse` in `mcp/tools.ts`).
 *
 * It signs in exactly that identity and makes nobody: the address must already be a person here,
 * active, in an active organization (the demo's seed made it). It records the sign-in as every door does
 * (`last_login_at`, which People, Home's sign-in counts and Recent sign-ins read), but writes no
 * `last_login_method`, so it never counts as the proof the setup link's window waits for.
 */

/** The one address the door signs in, or `null` when there is no door (also without `ADMIN_PLAYGROUND=on`). */
export function demoDoorEmail(): string | null {
  const config = env();
  return config.ADMIN_PLAYGROUND === "on" ? (config.ADMIN_DEMO_SIGNIN_EMAIL ?? null) : null;
}

/** Somebody else the demo lets a visitor be: an address the door may sign in, and the role the page names it by. */
export interface DemoPersona {
  email: string;
  role: string;
}

/** The demo's other people (`ADMIN_DEMO_PERSONAS`), none while the door is off. */
export function demoPersonas(): DemoPersona[] {
  const raw = env().ADMIN_DEMO_PERSONAS;
  if (!raw || demoDoorEmail() === null) return [];
  return raw
    .split(",")
    .map((entry) => {
      const [email = "", ...role] = entry.split("=");
      return { email: email.trim().toLowerCase(), role: role.join("=").trim() };
    })
    .filter((persona) => persona.email.includes("@") && persona.role);
}

/**
 * Whether this viewer is the demo's visitor: the door is on and they are one of the people it signs in (its
 * Owner, or a persona). The door signs in nobody else, so the identity is the mark. It is read from the
 * signed-in identity on every request, never from a cookie of its own, which a visitor could drop to get the
 * Owner's forms back.
 */
export function isDemoVisitor(viewer: { email: string } | null | undefined): boolean {
  const email = demoDoorEmail();
  if (email === null || !viewer) return false;
  const mine = viewer.email.trim().toLowerCase();
  return mine === email || demoPersonas().some((persona) => persona.email === mine);
}

/** Whether this viewer may change what the demo keeps off: an Owner, unless they are the demo's visitor. */
export function maySetUp(viewer: { email: string; role: string } | null | undefined): boolean {
  return viewer?.role === "owner" && !isDemoVisitor(viewer);
}

/** What a demo visitor is told by a form the demo keeps off, should they reach one. */
export const DEMO_KEEPS_OFF =
  "The demo keeps this off. Everyone shares one demo, so people's status, keys, connections, sign-in, email, AI keys, products and the server stay as the demo set them.";

/** Thirty presses per caller address in ten minutes, in this process. It bounds noise; it guards no secret. */
const presses = rateLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });

/** Whether this caller has pressed too often. Counts the press. */
export function demoDoorLimited(source: Request | HeaderBag, now: number = Date.now()): boolean {
  return presses.limited(limiterKey(clientIp(source)), now);
}

export type DemoDoorResult = { ok: true; identity: IdentityRow; persona: boolean } | { ok: false; reason: "off" | "not_ready" };

/**
 * The demo person, or the persona the visitor chose (`as`, which counts only when it is one of
 * `demoPersonas()`), if the door is on and the seed has made them; never anybody else.
 */
export async function signInDemoVisitor(db: Db, as?: string | null): Promise<DemoDoorResult> {
  const door = demoDoorEmail();
  if (!door) return { ok: false, reason: "off" };
  const chosen = as?.trim().toLowerCase();
  const email = chosen && demoPersonas().some((persona) => persona.email === chosen) ? chosen : door;
  const identity = await findByEmail(db, email);
  if (!identity || identity.kind !== "person" || identity.status !== "active") return { ok: false, reason: "not_ready" };
  const org = await getOrg(db, identity.orgId);
  // The demo's people live in the home org: a door that named somebody in a client org would sign a visitor into it.
  if (!org || org.status !== "active" || org.kind !== "home") return { ok: false, reason: "not_ready" };
  await db.update(identities).set({ lastLoginAt: sql`now()` }).where(eq(identities.id, identity.id));
  return { ok: true, identity, persona: email !== door };
}
