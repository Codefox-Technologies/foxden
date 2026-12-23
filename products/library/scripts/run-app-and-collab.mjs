/**
 * Next's standalone output cannot host a WebSocket upgrade, so live editing is a second process on its own
 * port. They live and die together: if one exits the others are stopped and the container exits non-zero,
 * so its restart policy brings them all back.
 */
import { fileURLToPath } from "node:url";
import { runLauncher, workerInApp } from "../packages/shared/src/jobs/app-launcher.mjs";

/** The container's processes, as the launcher takes them. Off leaves the separate `extractor` service in charge. */
export function appCommands(env = process.env) {
  return [
    // The image's `npm run start` is `PORT=3480 node server.js` (runtime-image.mjs rewrites `next start -p 3480`).
    { name: "app", command: "node", args: ["server.js"], env: { PORT: env.PORT || "3480" } },
    {
      name: "collab",
      command: "node",
      args: ["--import", "tsx", "collab/server.ts"],
      env: {
        COLLAB_PORT: env.COLLAB_PORT || "3481",
        // Editors are served only once the app reports this build's commit.
        COLLAB_APP_HEALTH_URL: env.COLLAB_APP_HEALTH_URL || "http://127.0.0.1:3480/api/health",
      },
    },
    ...(workerInApp(env) ? [{ name: "extractor", command: "node", args: ["--import", "tsx", "lib/files/worker.ts"] }] : []),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The extractor's reads have a 60 s deadline and finish before it exits (the container's stop_grace_period is 75 s).
  await runLauncher(appCommands(), { grace: 70_000 });
}
