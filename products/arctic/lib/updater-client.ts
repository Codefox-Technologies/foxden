/** The URL alone never enables the box updater: `ARCTIC_UPDATER_SECRET` must be set too. */

import * as shared from "@codefox/shared/updates/updater-client";
import { stackValue } from "./deployment";

export type { UpdaterJournal } from "@codefox/shared/updates/updater-client";

type Env = Record<string, string | undefined>;

const ARCTIC_UPDATER: shared.UpdaterEndpoint = {
  appId: "arctic-updater",
  secretVar: "ARCTIC_UPDATER_SECRET",
  resolveUrl: (env) => stackValue("ARCTIC_UPDATER_URL", env),
};

export const updaterConfigured = (env: Env = process.env) => shared.updaterConfigured(ARCTIC_UPDATER, env);
export const updaterStatus = (env: Env = process.env, fetchImpl: typeof fetch = fetch) => shared.updaterStatus(ARCTIC_UPDATER, env, fetchImpl);
export const requestUpdate = (tag: string, env: Env = process.env, fetchImpl: typeof fetch = fetch) =>
  shared.requestUpdate(ARCTIC_UPDATER, tag, env, fetchImpl);
export const requestRestart = (tag: string, env: Env = process.env, fetchImpl: typeof fetch = fetch) =>
  shared.requestRestart(ARCTIC_UPDATER, tag, env, fetchImpl);
