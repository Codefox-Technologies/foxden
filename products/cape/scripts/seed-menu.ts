/**
 * `npx tsx scripts/seed-menu.ts --number <E.164> --template <name> [--settings '<json>']`. Settings are validated by
 * the schema the engine uses, so an invalid menu is refused here rather than discovered by a caller.
 */
import { parseArgs } from "node:util";
import postgres from "postgres";
import { MENU_TEMPLATES, validateNumberRouting, type MenuTemplate } from "@/lib/engine/plan/menu";

export const DEFAULT_MENU = {
  prompt: "Thank you for calling Codefox. For the team, press 1. To leave a message, press 2.",
  options: [
    { digit: "1", label: "Team", target: { kind: "queue" } },
    { digit: "2", label: "Message", target: { kind: "voicemail" } },
  ],
  timeoutSeconds: 5,
};

async function main() {
  const { values } = parseArgs({ options: { number: { type: "string" }, template: { type: "string" }, settings: { type: "string" } } });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  if (!values.number || !/^\+[1-9]\d{6,14}$/.test(values.number)) throw new Error("--number must be E.164");
  const template = values.template as MenuTemplate;
  if (!MENU_TEMPLATES.includes(template)) throw new Error(`--template must be one of ${MENU_TEMPLATES.join(", ")}`);
  const settings = values.settings ? JSON.parse(values.settings) : template === "menu" ? DEFAULT_MENU : {};
  validateNumberRouting(template, settings);
  const sql = postgres(url, { max: 1 });
  try {
    const rows = await sql`UPDATE numbers SET menu_template = ${template}, menu_settings = ${sql.json(settings)}
      WHERE e164 = ${values.number} RETURNING id, e164, menu_template`;
    if (!rows.length) throw new Error(`no number ${values.number}`);
    console.log(JSON.stringify(rows[0]));
  } finally { await sql.end(); }
}

if (process.argv[1]?.endsWith("seed-menu.ts")) main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
