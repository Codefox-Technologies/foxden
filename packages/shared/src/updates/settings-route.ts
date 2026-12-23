/**
 * `/api/settings/updates`: a product's route file is its auth guard and its updater endpoint. No PATCH: outside
 * Arctic the automatic-updates switch is the box updater's (`foxden update --auto on|off`). `updaterAnswers` is
 * the same pair for MCP tools.
 */

import { readBuildStamp } from "./build-stamp.ts";
import { sidecarCheck } from "./registry-check.ts";
import { answerApply, readUpdatesStatus, releaseNotesUrl, type Answer, type UpdatesStatus } from "./status.ts";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterEndpoint } from "./updater-client.ts";

/** This install's status and its Update answer, read through the product's box updater endpoint. */
export function updaterAnswers(updater: UpdaterEndpoint): {
  status: () => Promise<UpdatesStatus>;
  apply: (body: unknown) => Promise<Answer>;
} {
  return {
    status: () =>
      readUpdatesStatus({
        stamp: readBuildStamp(process.env),
        check: () => sidecarCheck(updater),
        configured: updaterConfigured(updater),
        journal: () => updaterStatus(updater),
        notesUrl: releaseNotesUrl(process.env),
      }),
    apply: (body) =>
      answerApply({
        body,
        configured: updaterConfigured(updater),
        check: () => sidecarCheck(updater),
        request: (tag) => requestUpdate(updater, tag),
      }),
  };
}

export interface UpdatesRouteOptions {
  updater: UpdaterEndpoint;
  /**
   * Null to go on, or the refusal to send as it is. `apply` is the POST, so a guard can be stricter for a change
   * than for a read.
   */
  guard: (action: "read" | "apply", req?: Request) => Promise<Response | null>;
  /** Headers on the answers past the guard (`Cache-Control: no-store`, say), per method. */
  headers?: { read?: HeadersInit; apply?: HeadersInit };
}

/** `export const { GET, POST } = updatesRoute({ updater, guard })`. */
export function updatesRoute(o: UpdatesRouteOptions): {
  GET: (req?: Request) => Promise<Response>;
  POST: (req: Request) => Promise<Response>;
} {
  const answers = updaterAnswers(o.updater);
  return {
    async GET(req) {
      const refused = await o.guard("read", req);
      if (refused) return refused;
      return Response.json(await answers.status(), o.headers?.read ? { headers: o.headers.read } : undefined);
    },
    async POST(req) {
      const refused = await o.guard("apply", req);
      if (refused) return refused;
      // A body that is not JSON is `undefined` (answered 400); JSON that is not an object reads as `{}`.
      const body = await req.json().then(
        (parsed: unknown) => (parsed && typeof parsed === "object" ? parsed : {}),
        () => undefined,
      );
      const a = await answers.apply(body);
      return Response.json(a.body, { status: a.status, ...(o.headers?.apply ? { headers: o.headers.apply } : {}) });
    },
  };
}
