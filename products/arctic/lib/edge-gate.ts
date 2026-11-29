import { LINK_SHARING_COPY } from "@codefox/shared/access";

/** An environment to read the gate from; `process.env` is one. */
type GateEnv = Readonly<Record<string, string | undefined>>;

/**
 * Whether this install sits behind the edge's shared password: the Caddy `basic_auth` block in
 * `infra/caddy/Caddyfile`, or the one `foxden init` writes for a shared ingress. Both read the same `.env` keys the
 * app container gets, and both gate every path, `/s/<token>` included, so a share link's recipient meets the
 * password before the page.
 *
 * Same rule as the Caddyfile: only the literal `off` retires the gate, and it can only run with a user set. A box
 * whose gate is host nginx's `auth_basic` sets none of these keys and reads as ungated.
 */
export function edgeGateOn(env: GateEnv = process.env): boolean {
  return Boolean(env.ARCTIC_BASIC_AUTH_USER?.trim()) && env.ARCTIC_BASIC_AUTH_GATE !== "off";
}

/**
 * The sentence the share sheet prints under a live link, decided here and nowhere else, so what the sheet promises
 * is what this box does: no sign-in at all, or no account but the server's password first.
 */
export function shareLinkNote(env: GateEnv = process.env): string {
  return edgeGateOn(env) ? LINK_SHARING_COPY.gatedNote : LINK_SHARING_COPY.anyoneNote;
}
