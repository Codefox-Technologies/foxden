/**
 * Tier 2 diagnostic probe: WHY is the signed-out guest join refused?
 *
 * The rig's guest puppets reach a real "Join now" green room (meeting access
 * set to Open) and are then bounced to the Meet marketing page. The rig's own
 * screenshot lands 150s later, long after whatever Meet said has gone. This
 * probe captures the seconds AROUND the click: URL + page text every 2s, with
 * screenshots, so the refusal names itself.
 *
 * Variables it removes: the host STAYS in the call here (so admission is
 * possible even if the Open override doesn't apply), and it optionally
 * accepts Google's cookie consent first (this box is in the EU; a fresh
 * signed-out profile has consented to nothing).
 *
 * Run: docker exec canary-puppets node_modules/.bin/tsx /app/rig/tier2-guest-probe.ts
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type BrowserContext, type Page } from "playwright";
import { startXvfb, waitForDisplay } from "../src/display.js";

const pexec = promisify(execFile);
const OUT_DIR = "/app/rig-out";
const PROFILE_MASTER = "/app/profile";
const DISPLAY = ":100";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[probe] ${m}`);

async function launch(name: string, signedIn: boolean): Promise<BrowserContext> {
  const dir = `/tmp/probe-profile-${name}`;
  await pexec("rm", ["-rf", dir]);
  if (signedIn) await pexec("cp", ["-a", PROFILE_MASTER, dir]);
  else await pexec("mkdir", ["-p", dir]);
  const env: Record<string, string> = { DISPLAY };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "DISPLAY") env[k] = v;
  return chromium.launchPersistentContext(dir, {
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
      "--no-first-run",
      "--no-default-browser-check",
      "--password-store=basic",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
    permissions: ["microphone", "camera"],
    env,
  });
}

async function click(page: Page, sel: string, timeout = 400): Promise<boolean> {
  try {
    const loc = page.locator(sel).first();
    if (await loc.isVisible({ timeout })) {
      await loc.click({ timeout: 2_000 });
      return true;
    }
  } catch {
    /* absent */
  }
  return false;
}

const bodyText = (page: Page): Promise<string> =>
  page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 300)).catch(() => "(no body)");

async function main(): Promise<void> {
  const xvfb = startXvfb(DISPLAY, "1280x800x24");
  const contexts: BrowserContext[] = [];
  try {
    await waitForDisplay(DISPLAY);

    // ---- Host: create a meeting, set Open, and STAY in it.
    const hostCtx = await launch("host", true);
    contexts.push(hostCtx);
    const host = await hostCtx.newPage();
    await host.goto("https://meet.google.com/new", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await host.waitForURL(/meet\.google\.com\/[a-z]{3}-[a-z]{4,}-[a-z]{3}/, { timeout: 60_000 });
    for (let i = 0; i < 60; i++) {
      await click(host, 'button:has-text("Got it")');
      if (await host.locator('[aria-label*="Leave call"]').first().isVisible({ timeout: 500 }).catch(() => false)) break;
      await click(host, 'button:has-text("Join now")');
      await sleep(1_000);
    }
    const url = host.url().split("?")[0];
    log(`host in call: ${url}`);

    // Same selector cascade as the driver — a narrower one silently missed
    // the panel here on the first probe run and left the meeting on Trusted.
    for (const sel of [
      'button[aria-label*="Host controls" i]',
      '[aria-label*="Host controls" i]',
      'button:has-text("Host controls")',
    ]) {
      if (await click(host, sel)) break;
    }
    await sleep(1_500);
    for (const sel of ['button:has-text("Meeting access")', 'button:has-text("Access type")']) {
      if (await click(host, sel)) {
        await sleep(800);
        break;
      }
    }
    let openClicked = false;
    for (const sel of [
      '[role="radio"]:has-text("Open")',
      '[role="menuitemradio"]:has-text("Open")',
      'label:has-text("Open")',
      'li:has-text("Open")',
    ]) {
      if (await click(host, sel)) {
        openClicked = true;
        break;
      }
    }
    await sleep(1_500);
    // aria-checked lives on a node the :has-text() locator doesn't resolve to,
    // so it reads back null even when the radio is visibly selected. The
    // reliable tell is downstream and logged below: a signed-out guest sees
    // "Join now" under Open and "Ask to join" under Trusted.
    await host.screenshot({ path: join(OUT_DIR, "probe-hostcontrols.png") }).catch(() => {});
    await host.keyboard.press("Escape").catch(() => {});
    log(`meeting access → Open: clicked=${openClicked} (confirm via the guest CTA below)`);

    // Variants to run: default is the pair that isolates cookie consent.
    // RIG_PROBE_VARIANTS=no-consent runs just one (e.g. to test Open + host
    // present, the cell the first probe run missed).
    const variants = (process.env.RIG_PROBE_VARIANTS || "no-consent,with-consent")
      .split(",")
      .map((v) => v.trim()) as Array<"no-consent" | "with-consent">;
    for (const variant of variants) {
      const gctx = await launch(`guest-${variant}`, false);
      contexts.push(gctx);
      const g = await gctx.newPage();

      if (variant === "with-consent") {
        // A fresh signed-out profile in the EU has consented to nothing;
        // Google's interstitial can silently poison later navigations.
        await g.goto("https://www.google.com/", { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
        for (const sel of [
          'button:has-text("Accept all")',
          'button:has-text("I agree")',
          'button:has-text("Reject all")',
          '[aria-label="Accept all"]',
        ]) {
          if (await click(g, sel, 2_000)) {
            log(`${variant}: cookie consent handled via ${sel}`);
            break;
          }
        }
        await sleep(2_000);
      }

      await g.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await sleep(4_000);
      for (const sel of ['button:has-text("Got it")', 'button:has-text("Accept all")', 'button:has-text("I agree")']) {
        await click(g, sel);
      }
      log(`${variant}: green room url=${g.url()}`);
      log(`${variant}: green room text="${await bodyText(g)}"`);
      await g.screenshot({ path: join(OUT_DIR, `probe-${variant}-0-greenroom.png`) }).catch(() => {});

      const nameInput = g.locator('input[placeholder="Your name"], input[aria-label="Your name"]').first();
      if (await nameInput.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await nameInput.fill("Rig Puppet").catch(() => {});
        log(`${variant}: name filled = "${await nameInput.inputValue().catch(() => "")}"`);
      } else {
        log(`${variant}: NO name input visible`);
      }

      const joinBtn = g
        .locator('button:has-text("Join now"), button:has-text("Ask to join"), [aria-label="Join now"], [aria-label="Ask to join"]')
        .first();
      const cta = await joinBtn.innerText().catch(() => "(none)");
      log(`${variant}: CTA = "${cta.trim()}"`);
      await joinBtn.click({ timeout: 5_000 }).catch((e) => log(`${variant}: click failed ${e.message}`));

      // The interesting 40 seconds.
      for (let i = 1; i <= 20; i++) {
        await sleep(2_000);
        const u = g.url();
        const t = await bodyText(g);
        log(`${variant} +${i * 2}s url=${u}`);
        log(`${variant} +${i * 2}s text="${t}"`);
        if (i === 2 || i === 5 || i === 10) {
          await g.screenshot({ path: join(OUT_DIR, `probe-${variant}-${i * 2}s.png`) }).catch(() => {});
        }
        if (!u.includes("meet.google.com")) {
          log(`${variant}: BOUNCED off Meet at +${i * 2}s`);
          await g.screenshot({ path: join(OUT_DIR, `probe-${variant}-bounced.png`) }).catch(() => {});
          break;
        }
        if (await g.locator('[aria-label*="Leave call"]').first().isVisible({ timeout: 500 }).catch(() => false)) {
          log(`${variant}: JOINED SUCCESSFULLY at +${i * 2}s`);
          await g.screenshot({ path: join(OUT_DIR, `probe-${variant}-joined.png`) }).catch(() => {});
          break;
        }
      }
      await g.screenshot({ path: join(OUT_DIR, `probe-${variant}-final.png`) }).catch(() => {});
      log(`${variant}: final url=${g.url()}`);
    }
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    xvfb.kill("SIGTERM");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[probe] fatal:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
