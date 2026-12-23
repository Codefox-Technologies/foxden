/**
 * node --import tsx scripts/page-preview.ts <folder> [--port <n>] [--host <address>]
 * node --import tsx scripts/page-preview.ts <folder> --pictures <dir> [--playwright <dir>]
 * It runs the Library's own code, so it cannot drift. Only who may ask is written again
 * (./page-preview/server.ts), since the Library reads that from its database (frame-token.ts).
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { playwright, type Engine } from "./page-preview/playwright";
import { folderSource, PLACES, serve } from "./page-preview/server";

async function pictures(folder: string, out: string, playwrightDir: string | undefined): Promise<boolean> {
  const pw = await playwright(playwrightDir);
  const { server, port, load } = await serve(folderSource(folder), "127.0.0.1", 0, () => {});
  // A folder a save would refuse has nothing to picture: what it said is already printed.
  if (!(await load()).ok) {
    server.close();
    return false;
  }
  const base = `http://127.0.0.1:${port}`;
  await mkdir(out, { recursive: true });
  const desktop = { viewport: { width: 1440, height: 900 } };
  // Firefox has no phone mode in Playwright: it is given the phone's width.
  const sizes: Record<Engine, Record<"phone" | "desktop", object>> = {
    chromium: { phone: pw.devices["Pixel 7"]!, desktop },
    firefox: { phone: { viewport: { width: 390, height: 844 } }, desktop },
    webkit: { phone: pw.devices["iPhone 14"]!, desktop },
  };
  const shots: Array<{ engine: string; size: string; place: string; picture: string; state: string | null; problems: string[] }> = [];
  for (const engine of Object.keys(sizes) as Engine[]) {
    const browser = await pw[engine].launch();
    for (const [size, options] of Object.entries(sizes[engine])) {
      for (const place of Object.keys(PLACES)) {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        const problems: string[] = [];
        page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text().slice(0, 300)}`));
        page.on("pageerror", (e) => problems.push(`error: ${e.message.slice(0, 300)}`));
        page.on("response", (r) => r.status() >= 400 && problems.push(`refused (${r.status()}): ${new URL(r.url()).pathname.slice(0, 200)}`));
        let state: string | null = null;
        try {
          await page.goto(`${base}/${place}`);
          await page.waitForSelector('.lib-artifact:not([data-state="loading"])', { timeout: 15_000 });
          await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
          // Past the frame's own settling: its first heights, and a second load a page's first script might cause.
          await page.waitForTimeout(1500);
          state = await page.getAttribute(".lib-artifact", "data-state");
        } catch (e) {
          problems.push(`not shown: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
        }
        if (state && state !== "shown") problems.push(state === "stopped" ? "stopped: the frame loaded a second time or tried to leave" : `the frame is ${state}`);
        const picture = `${engine}-${size}-${place}.png`;
        await page.screenshot({ path: path.join(out, picture) }).catch(() => {});
        await context.close();
        shots.push({ engine, size, place, picture, state, problems: [...new Set(problems)] });
        console.log(`${problems.length ? "FAIL" : "ok  "} ${engine} ${size} /${place}${problems.length ? `\n     ${[...new Set(problems)].join("\n     ")}` : ""}`);
      }
    }
    await browser.close();
  }
  server.close();
  const loaded = await load();
  await writeFile(path.join(out, "report.json"), JSON.stringify({ save: loaded.ok ? loaded.saved.notes : { refused: loaded.message }, shots }, null, 1));
  const failed = shots.filter((s) => s.problems.length).length;
  console.log(`\n${shots.length - failed} of ${shots.length} shown without a problem. Pictures and report.json are in ${out}`);
  return failed === 0;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: "string" }, host: { type: "string" }, pictures: { type: "string" }, playwright: { type: "string" } } });
  if (positionals.length !== 1) throw new Error("usage: page-preview.ts <folder> [--port <n>] [--host <address>] [--pictures <dir> [--playwright <dir>]]");
  const folder = path.resolve(positionals[0]!);
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Error(`${positionals[0]} is not a folder.`);
  if (values.pictures) {
    if (!(await pictures(folder, path.resolve(values.pictures), values.playwright ?? process.env.PLAYWRIGHT_PATH))) process.exitCode = 1;
    return;
  }
  const hostname = values.host ?? "127.0.0.1";
  const { port } = await serve(folderSource(folder), hostname, Number(values.port ?? 0), console.log);
  const shown = hostname === "0.0.0.0" || hostname === "::" ? os.hostname() : hostname.includes(":") ? `[${hostname}]` : hostname;
  console.log(`${path.basename(folder)}, as the Library will show it: http://${shown}:${port}/`);
  for (const [p, { says }] of Object.entries(PLACES)) console.log(`  http://${shown}:${port}/${p}   as ${says}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
