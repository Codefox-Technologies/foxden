import { SUITE_RESTART_QUERY, SUITE_UPDATE_PATH, suiteUpdateHeaders, type SuiteUpdateStatus } from "@codefox/shared/updates/suite-update.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { updateInstall, updateRead, updateRestart } from "@codefox/shared/suite/admin-messages.ts";
import { feedSecretFor } from "@/config/env";
import { productOrigin, type MirroredApp } from "@/modules/mirror/service";
import { askProduct, type Asked } from "@/modules/suite-ask";

/**
 * Only from this console's own page or an Owner's click, never on a product's request path. A product that
 * does not answer reads as null, and the page leads to the product's own Updates page.
 */

const TIMEOUT_MS = 4000;

function target(app: MirroredApp): Asked | null {
  const origin = productOrigin(app);
  const secret = feedSecretFor(app);
  return origin && secret ? { app, origin, secret } : null;
}

/** `method` and `query` are how a build with no suite door is asked it: an Owner updates such a product from here. */
function ask<Answer>(to: Asked, message: SuiteMessage<Record<string, never>, Answer>, timeoutMs: number, method: "GET" | "POST", query = ""): Promise<Response> {
  return askProduct(to, message, {}, timeoutMs, {
    older: () => ({
      url: `${to.origin.replace(/\/+$/, "")}${SUITE_UPDATE_PATH}${query}`,
      init: { method, headers: suiteUpdateHeaders(method, to.secret, Date.now(), query) },
    }),
  });
}

/** Null when it cannot be read. */
export async function readProductUpdate(app: MirroredApp): Promise<SuiteUpdateStatus | null> {
  const to = target(app);
  if (!to) return null;
  try {
    const response = await ask(to, updateRead, TIMEOUT_MS, "GET");
    if (!response.ok) return null;
    const body = (await response.json()) as SuiteUpdateStatus;
    return body && typeof body === "object" && "check" in body ? body : null;
  } catch {
    return null;
  }
}

export type AskedToUpdate = { ok: true } | { ok: false; error: string };

export async function askProductToUpdate(app: MirroredApp): Promise<AskedToUpdate> {
  const to = target(app);
  if (!to) return { ok: false, error: "This product is not connected to Admin, so Admin cannot ask it to update." };
  try {
    const response = await ask(to, updateInstall, 15_000, "POST");
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const said = body && typeof body.error === "string" ? body.error : null;
    if (response.status === 404) return { ok: false, error: "This product's version cannot be updated from Admin yet. Update it once from the server, with foxden update." };
    return { ok: false, error: said ?? `The product answered ${response.status}.` };
  } catch {
    return { ok: false, error: "The product did not answer. Check that it is running, then try again." };
  }
}

/** The same signed route as an update, with the action in what is signed. */
export async function askProductToRestart(app: MirroredApp): Promise<AskedToUpdate> {
  const to = target(app);
  if (!to) return { ok: false, error: "This product is not connected to Admin, so Admin cannot ask it to restart." };
  try {
    const response = await ask(to, updateRestart, 15_000, "POST", SUITE_RESTART_QUERY);
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const said = body && typeof body.error === "string" ? body.error : null;
    // A build from before the action checks the signature without the query, and refuses it.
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

