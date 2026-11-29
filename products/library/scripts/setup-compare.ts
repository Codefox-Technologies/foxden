/**
 * Whether two installs are configured alike: reads each one's configuration straight from its
 * tables, keyed as a setup file keys it, and prints every difference (lib/setup/compare.ts, which says what is
 * compared and how). It does not use the exporter, so a part the exporter forgot shows here as a difference rather
 * than passing unseen. The proof that a setup file rebuilds an install: apply it to an empty database, then compare
 * that with the install it came from.
 *
 *   node --import tsx scripts/setup-compare.ts --a <database url | snapshot.json> --b <database url | snapshot.json> [--domain <organisation's domain>]
 *   node --import tsx scripts/setup-compare.ts --snapshot <database url> [--domain <domain>] > snapshot.json
 *
 * `--snapshot` writes one install's configuration as JSON instead, for an install whose database the other cannot
 * reach (production: take it on its box, carry the file, compare here). Read only: every connection is opened
 * read-only. Exits 1 when anything differs.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { configuration, differences, fromSnapshot, snapshotOf, type Configuration } from "@/lib/setup/compare";

/** A database, opened so that nothing it is asked can write. */
const readOnly = (url: string) => postgres(url, { max: 1, onnotice: () => {}, connection: { default_transaction_read_only: true } });

async function read(where: string, domain: string | undefined): Promise<Configuration> {
  if (!/^postgres(ql)?:\/\//.test(where)) return fromSnapshot(JSON.parse(readFileSync(where, "utf8")));
  const sql = readOnly(where);
  try {
    return await configuration(sql, domain);
  } finally {
    await sql.end();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { a: { type: "string" }, b: { type: "string" }, domain: { type: "string" }, snapshot: { type: "string" } } });
  if (values.snapshot) {
    console.log(JSON.stringify(snapshotOf(await read(values.snapshot, values.domain)), null, 2));
    return;
  }
  if (!values.a || !values.b) throw new Error("usage: setup-compare.ts --a <database url | snapshot.json> --b <database url | snapshot.json> [--domain <domain>], or --snapshot <database url>");
  const [a, b] = await Promise.all([read(values.a, values.domain), read(values.b, values.domain)]);
  let count = 0;
  for (const { part, inA, inB, lines } of differences(a, b)) {
    count += lines.length;
    console.log(`${part}: ${inA} in a, ${inB} in b, ${lines.length ? `${lines.length} difference${lines.length === 1 ? "" : "s"}` : "the same"}`);
    for (const l of lines) console.log(l);
  }
  console.log(`not configuration, not compared: a ${JSON.stringify(a.notes)}, b ${JSON.stringify(b.notes)}`);
  console.log(count ? `${count} difference${count === 1 ? "" : "s"}` : "configured alike");
  if (count) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
