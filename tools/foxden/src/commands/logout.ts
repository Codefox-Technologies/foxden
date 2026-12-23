/**
 * `foxden logout [--json]`: forget this machine's token, and revoke it.
 * The two halves fail independently: the local file is always cleared (a
 * laptop with no network must still forget), and revocation is attempted so a
 * token that has left the machine is dead, not merely deleted.
 */
import { RealFs } from "../ports/fs.ts";
import type { FsPort } from "../ports/fs.ts";
import { revokeToken, type FetchLike } from "../adapters/issuer.ts";
import { clearCredentials, readCredentials } from "../auth/credentials.ts";
import { processCapabilities, type Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson, note } from "../term/json.ts";
import { emitHelp, flagFailure, wantsHelp } from "../term/usage.ts";
import { splitTarget } from "../target.ts";

const USAGE = "foxden logout: usage: foxden logout [--json]";

/** The `--help` page: usage, options, examples, the account-command shape. */
const HELP = [
  USAGE,
  "",
  "Options",
  "  --json   one JSON document on stdout: {signedIn:false, revoked:<true|false>}",
  "",
  "Examples",
  "  foxden logout          forget this machine's token, and revoke it server-side",
  "  foxden logout --json   the same, reported as one JSON document",
  "",
  "  The local file is always cleared, even with no network; the revocation is",
  "  attempted so a token that has left this machine is dead, not merely deleted.",
  "  To point foxden at a different server instead, see `foxden server forget`.",
].join("\n");

export interface LogoutDeps {
  fs?: FsPort;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  /** The terminal `main` resolved once (plan §10b). */
  caps?: Capabilities;
}

export async function run(args: string[], deps: LogoutDeps = {}): Promise<number> {
  const caps = deps.caps ?? processCapabilities(args, deps.env);
  if (wantsHelp(args)) {
    return emitHelp(args, "logout", HELP, caps);
  }
  // Nothing positional: `foxden logout junk` signed out and exited 0.
  const badFlag = flagFailure("foxden logout", args, caps, { positionals: 0 });
  if (badFlag !== null) return badFlag;
  const json = args.includes("--json");
  // `main` leaves `--host` in argv here; ignoring it silently misread the
  // operator, who meant a different box.
  if (splitTarget(args).host !== undefined) {
    return failJson(
      json,
      "foxden logout: --host operates a remote server, and the token being revoked lives on this machine.\n" +
        "  → foxden logout   the same, without --host", { caps },
    );
  }
  const env = deps.env ?? {};
  const fs = deps.fs ?? new RealFs();
  const fetchImpl = deps.fetchImpl ?? fetch;

  const existing = await readCredentials(fs, env, caps);
  if (!existing) {
    if (json) emitJson({ signedIn: false, revoked: false });
    else note("Not signed in.", undefined, caps);
    return 0;
  }

  const revoked = await revokeToken(fetchImpl, existing.issuer, existing.token);
  await clearCredentials(fs, env);

  if (json) emitJson({ signedIn: false, revoked });
  else if (revoked) note(`Signed out of ${existing.issuer}.`, undefined, caps);
  else
    note(
      `Signed out locally. ${existing.issuer} could not be reached, so the token is still live\n` +
        "  server-side. Revoke it in the console if this machine is lost.", undefined, caps,
    );
  return 0;
}
