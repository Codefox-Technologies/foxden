/**
 * The form's answer must not depend on whether an address has an account (`issueSignInLink`), and the server's
 * limits do. So the limits are kept a second time here, per browser and for ANY address of the right shape, in
 * a cookie: what the page says is true of every address alike.
 * The cookie decides nothing about who may sign in and holds no credential: deleting it only returns a browser
 * to the server's own, silent limits.
 */

/** `issueSignInLink`'s cooldown. */
export const ASK_COOLDOWN_MS = 60 * 1000;
/** A link lives ten minutes, and so does the memory of having asked for it. */
export const LINK_TTL_MS = 10 * 60 * 1000;
export const MAX_LIVE_LINKS = 3;

export const ASKED_COOKIE = "codefox_signin_asked";

export interface Asked {
  email: string;
  /** Oldest first: only the asks a link could still be alive from. */
  at: number[];
}

/** Null for anything this module did not write. */
export function readAsked(raw: string | undefined, now: number = Date.now()): Asked | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { email?: unknown; at?: unknown };
    if (typeof value.email !== "string" || value.email.length > 320 || !Array.isArray(value.at)) return null;
    const at = value.at
      .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t <= now && now - t < LINK_TTL_MS)
      .sort((a, b) => a - b)
      .slice(-MAX_LIVE_LINKS);
    return at.length > 0 ? { email: value.email, at } : null;
  } catch {
    return null;
  }
}

/** When another link may be asked for this address, or null when it may be asked for now. */
export function waitUntil(asked: Asked | null, rawEmail: string, now: number = Date.now()): number | null {
  if (!asked || asked.email !== rawEmail.trim().toLowerCase()) return null;
  const last = asked.at[asked.at.length - 1]!;
  const until = Math.max(last + ASK_COOLDOWN_MS, asked.at.length >= MAX_LIVE_LINKS ? asked.at[0]! + LINK_TTL_MS : 0);
  return until > now ? until : null;
}

export function withAsk(asked: Asked | null, rawEmail: string, now: number = Date.now()): Asked {
  const email = rawEmail.trim().toLowerCase();
  const before = asked && asked.email === email ? asked.at : [];
  return { email, at: [...before, now].slice(-MAX_LIVE_LINKS) };
}

/** The used link is no longer alive, so only the newest ask is kept, for the one-a-minute rule. */
export function afterSignIn(asked: Asked | null): Asked | null {
  return asked ? { email: asked.email, at: asked.at.slice(-1) } : null;
}
