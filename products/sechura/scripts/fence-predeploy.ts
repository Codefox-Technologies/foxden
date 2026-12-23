/**
 * The updater's pre-deploy check (UPDATER_PREDEPLOY_HOOK): run by the NEW build, inside the maintenance fence,
 * against the database it would inherit. Exit 0 lets the update go on; anything else refuses it, a check that
 * cannot answer included, and the output becomes the updater journal's error.
 * docker compose run --rm --no-deps -T app npm run --silent fence:predeploy
 */
import { pgClient } from "@/lib/db/client";
import { engineInterpreter, engineRunQuery } from "@/lib/automations/engine/predeploy";
import { predeployCheck } from "@/lib/ops/fence/predeploy";

async function main(): Promise<number> {
  const r = await predeployCheck(engineRunQuery, engineInterpreter);
  console.log(r.report);
  return r.ok ? 0 : 1;
}

main()
  .then(async (code) => {
    await pgClient().end({ timeout: 5 });
    process.exit(code);
  })
  .catch((e) => {
    console.error(`refused: the pre-deploy check could not run: ${(e as Error).message}`);
    process.exit(2);
  });
