import { LINK_SHARING_COPY } from "@codefox/shared/access";

type GateEnv = Readonly<Record<string, string | undefined>>;

/**
 * Whether the edge asks for a shared password, on every path, `/s/<token>` included. The Caddyfile's own rule:
 * only the literal `off` retires it, and it needs a user set. A box gated by host nginx's `auth_basic` reads
 * as ungated.
 */
export function edgeGateOn(env: GateEnv = process.env): boolean {
  return Boolean(env.ARCTIC_BASIC_AUTH_USER?.trim()) && env.ARCTIC_BASIC_AUTH_GATE !== "off";
}

/** What the share sheet promises must be what this box does: no sign-in at all, or the server's password first. */
export function shareLinkNote(env: GateEnv = process.env): string {
  return edgeGateOn(env) ? LINK_SHARING_COPY.gatedNote : LINK_SHARING_COPY.anyoneNote;
}
