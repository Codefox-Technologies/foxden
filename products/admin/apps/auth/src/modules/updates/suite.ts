import { SUITE_RESTART_QUERY, SUITE_UPDATE_PATH, suiteUpdateHeaders, type SuiteUpdateStatus } from "@codefox/shared/updates/suite-update.ts";
import { feedSecretFor } from "@/config/env";
import { productOrigin, type MirroredApp } from "@/modules/mirror/service";

/**
 * Admin's side of "Admin runs a product's update" (`@codefox/shared/updates/suite-update`): read a product's update
 * status and ask it to install the newest published build. Both are calls this console makes on its own Updates
 * page or from an Owner's click, never on a product's request path, and both are signed with that product's feed
 * secret. A product that does not answer (not connected, older than the route, or down) reads as null, and the
 * page falls back to the way to the product's own Updates page.
 */

const TIMEOUT_MS = 4000;

function target(app: MirroredApp): { url: string; secret: string } | null {
  const origin = productOrigin(app);
  const secret = feedSecretFor(app);
  return origin && secret ? { url: `${origin.replace(/\/+$/, "")}${SUITE_UPDATE_PATH}`, secret } : null;
}

/** The product's update status, or null when it cannot be read. */
export async function readProductUpdate(app: MirroredApp): Promise<SuiteUpdateStatus | null> {
  const to = target(app);
  if (!to) return null;
  try {
    const response = await fetch(to.url, {
      headers: suiteUpdateHeaders("GET", to.secret),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as SuiteUpdateStatus;
    return body && typeof body === "object" && "check" in body ? body : null;
  } catch {
    return null;
  }
}

export type AskedToUpdate = { ok: true } | { ok: false; error: string };

/** Ask the product to install the newest published build. The product decides which build that is. */
export async function askProductToUpdate(app: MirroredApp): Promise<AskedToUpdate> {
  const to = target(app);
  if (!to) return { ok: false, error: "This product is not connected to Admin, so Admin cannot ask it to update." };
  try {
    const response = await fetch(to.url, {
      method: "POST",
      headers: suiteUpdateHeaders("POST", to.secret),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const said = body && typeof body.error === "string" ? body.error : null;
    if (response.status === 404) return { ok: false, error: "This product's version cannot be updated from Admin yet. Update it once from the server, with foxden update." };
    return { ok: false, error: said ?? `The product answered ${response.status}.` };
  } catch {
    return { ok: false, error: "The product did not answer. Check that it is running, then try again." };
  }
}

/**
 * Ask the product to restart the build it is running (`requestRestart`, the update sequence with every container
 * recreated). The same signed route as an update, with the action in what is signed.
 */
export async function askProductToRestart(app: MirroredApp): Promise<AskedToUpdate> {
  const to = target(app);
  if (!to) return { ok: false, error: "This product is not connected to Admin, so Admin cannot ask it to restart." };
  try {
    const response = await fetch(`${to.url}${SUITE_RESTART_QUERY}`, {
      method: "POST",
      headers: suiteUpdateHeaders("POST", to.secret, Date.now(), SUITE_RESTART_QUERY),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const said = body && typeof body.error === "string" ? body.error : null;
    // A product on a build from before the action checks the signature without the query, and refuses it.
    if (response.status === 401 && said === "bad_signature") {
      return { ok: false, error: "This product is on a version from before Admin could restart it. Update it once, or restart it on the server, with foxden restart." };
    }
    if (response.status === 404 && (said === null || said === "not_configured")) {
      return { ok: false, error: "This product cannot be restarted from Admin yet. Restart it on the server, with foxden restart." };
    }
    return { ok: false, error: said ?? `The product answered ${response.status}.` };
  } catch {
    return { ok: false, error: "The product did not answer. Check that it is running, then try again." };
  }
}

