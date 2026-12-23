/**
 * Why the box's `docker login` failed, read from the daemon's own words, and
 * what `foxden update` says about it. A registry that refuses the pull token
 * and a box that cannot reach the registry both stop the updater's image being
 * pulled, but they want opposite fixes: a Culpeo deploy hit
 * packet loss to GitHub, and the advice to re-issue a token that was fine sent
 * an operator to rotate a credential over a network problem. `update` and
 * `update --auto` both turn the updater on, so both say it from here.
 */
import { pullPair } from "../adapters/ghcr.ts";
import type { Manifest } from "../manifest/schema.ts";
import { stripEscapes } from "../term/untrusted.ts";

/** `refused`: the registry answered no. `unreachable`: no answer came back.
 * `unknown`: anything else, said without a guess at the cause. */
export type LoginFailure = "refused" | "unreachable" | "unknown";

/** The local Docker daemon, not the registry: a socket it cannot open says
 * "permission denied" and "connection refused" too. */
const LOCAL_DAEMON = /docker daemon|docker\.sock/i;
const REFUSED =
  /\b40[13]\b|unauthori[sz]ed|forbidden|denied|incorrect username or password|authentication required|invalid (?:username|password|credentials)/i;
const UNREACHABLE =
  /deadline exceeded|\btime(?:out|d out)|request canceled|connection (?:refused|reset)|no such host|dial tcp|network is unreachable|no route to host|name resolution|server misbehaving/i;

/** A refusal is checked before reachability: a registry that said no was reached. */
export function classifyLoginFailure(detail: string): LoginFailure {
  if (LOCAL_DAEMON.test(detail)) return "unknown";
  if (REFUSED.test(detail)) return "refused";
  if (UNREACHABLE.test(detail)) return "unreachable";
  return "unknown";
}

export interface LoginRefusal {
  failure: LoginFailure;
  /** The status line's failed text. */
  line: string;
  /** Finishes a `foxden update: ` sentence (lowercase): what happened, the
   * daemon's words on their own line, then the `→` lines. */
  text: string;
}

/** `detail` is `registryLogin`'s return, the box's own bytes; `retry` is the
 * command to run again once the box can reach the registry. */
export function loginRefusal(
  manifest: Pick<Manifest, "env" | "images">,
  env: ReadonlyMap<string, string>,
  detail: string,
  retry: string,
): LoginRefusal {
  const pair = pullPair(manifest, env);
  const host = stripEscapes(pair.registry.split("/")[0]!);
  const said = stripEscapes(detail)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `\n  ${line}`)
    .join("");
  const failure = classifyLoginFailure(detail);
  if (failure === "refused") {
    return {
      failure,
      line: "the registry rejected the pull token",
      text:
        `the registry rejected this server's pull token, so the updater's image cannot be pulled.${said}\n` +
        `  → re-issue the token, \`foxden settings set ${pair.tokenKey ?? "the pull token"}\`, then run this again`,
    };
  }
  if (failure === "unreachable") {
    const probe = `curl -sS https://${host}/v2/`;
    const column = Math.max(probe.length, retry.length) + 3;
    return {
      failure,
      line: "the server could not reach the registry",
      text:
        `this server could not reach the registry at "${host}", so the updater's image cannot be pulled; the pull token was not the problem.${said}\n` +
        `  → ${probe.padEnd(column)}from the server: any answer, even UNAUTHORIZED, means it can reach the registry\n` +
        `  → ${retry.padEnd(column)}again once it can`,
    };
  }
  return {
    failure,
    line: "signing in to the registry failed",
    text:
      `signing in to the registry at "${host}" failed, so the updater's image cannot be pulled.${said}\n` +
      `  → ${retry}   again once what docker said above is dealt with`,
  };
}

/** Docker's reason, once: it repeats a failure for every image and layer, and says each twice. */
export function dockerSaid(detail: string): string {
  const text = stripEscapes(detail);
  const missing = /([\w./-]+:[\w.-]+): not found/.exec(text);
  if (missing) return `${missing[1]} is not published.`;
  return text.split("\n").map((line) => line.trim().replace(/^Error response from daemon: /, "")).filter(Boolean).at(-1) ?? "";
}
