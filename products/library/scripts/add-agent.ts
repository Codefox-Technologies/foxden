/**
 * node --import tsx scripts/add-agent.ts --as <admin address> --name "Wiki keeper"
 * For a Library with no Foxden Admin to invite one. It holds no key: MCP reaches Library only through the
 * gateway.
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
