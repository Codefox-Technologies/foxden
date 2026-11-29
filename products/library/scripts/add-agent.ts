/**
 * Adds an agent identity, as an admin, with no Foxden Admin to invite one (lib/people/agents.ts):
 *
 *   node --import tsx scripts/add-agent.ts --as <admin address> --name "Wiki keeper"
 *
 * The admin becomes its owner and manages its personal space beside it. Prints the agent's id. It holds no key: MCP
 * reaches Library only through the `foxden` gateway in Foxden Admin. Needs the app's environment (DATABASE_URL).
 */
import { parseArgs } from "node:util";
import { closeDb, getDb } from "@/lib/db/client";
import { operator } from "@/lib/import/operator";
import { addAgent } from "@/lib/people/agents";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { as: { type: "string" }, name: { type: "string" } } });
  if (!values.name) throw new Error('usage: add-agent.ts --as <admin address> --name "<the agent\'s name>"');
  const admin = await operator(getDb(), values.as);
  const made = await addAgent(getDb(), admin, { name: values.name });
  console.log(JSON.stringify({ agent_id: made.agentId, name: made.name }, null, 2));
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
