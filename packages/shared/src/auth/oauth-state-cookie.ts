/**
 * Short-lived cookie carrying `state` + `nonce` across the direct-Google redirect.
 * No `next=` destination (open-redirect surface). One cookie, not two, so a partial
 * arrival is unrepresentable. Unsigned: the values are random and httpOnly suffices.
 */

const MAX_AGE_SECONDS = 600;

export interface OauthState {
  state: string;
  nonce: string;
}

export function packOauthState(value: OauthState): string {
  return JSON.stringify(value);
}

/** Type-checks every field: `{"state":null}` must never feed `statesMatch(null, null)`. */
export function unpackOauthState(raw: string | undefined): OauthState | null {
  return unpackState(raw, ["state", "nonce"]);
}

export function unpackState<K extends string>(
  raw: string | undefined,
  keys: readonly K[],
): Record<K, string> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const out = {} as Record<K, string>;
    for (const key of keys) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value !== "string" || !value) return null;
      out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

export function oauthCookieOptions(secure: boolean): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
} {
  return {
    httpOnly: true,
    // Required: `strict` withholds the cookie on the cross-site callback GET.
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  };
}
