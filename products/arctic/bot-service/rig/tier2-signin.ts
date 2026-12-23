/**
 * Signs a rig account in once and leaves the session in a docker volume: pnpm run rig:signin <account>. The
 * password comes from the environment: never an argv value, never logged, never in the repo.
 * When Google refuses an automated browser this stops on purpose, and a person signs in over noVNC.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { startXvfb, waitForDisplay } from "../src/display.js";

const OUT_DIR = "/app/rig-out";
const DISPLAY = ":101"; // Not the driver's :100: they may run at the same time.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => console.log(`[signin] ${m}`);

const BLOCK_PHRASES = [
  "Couldn't sign you in",
  "This browser or app may not be secure",
  "Try using a different browser",
];

async function click(page: Page, sel: string, timeout = 1_500): Promise<boolean> {
  try {
    const loc = page.locator(sel).first();
    if (await loc.isVisible({ timeout })) {
      await loc.click({ timeout: 5_000 });
      return true;
    }
  } catch {
    /* absent */
  }
  return false;
}

const bodyText = (page: Page): Promise<string> =>
  page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 400)).catch(() => "");

async function dismissInterstitials(page: Page): Promise<void> {
  for (const sel of [
    'button:has-text("Not now")',
    'button:has-text("Skip")',
    'button:has-text("Confirm")',
    'button:has-text("Continue")',
    'button:has-text("I understand")',
    'button:has-text("Accept all")',
    'button:has-text("Got it")',
  ]) {
    if (await click(page, sel, 800)) console.log(`[signin] dismissed interstitial: ${sel}`);
  }
}

/** Every step, because the end state is only where Google bounced to, never the cause. */
async function trace(page: Page, label: string, step: string): Promise<string> {
  const text = await bodyText(page);
  console.log(`[signin] step=${step} url=${page.url()}`);
  console.log(`[signin] step=${step} text="${text.slice(0, 260)}"`);
  await page.screenshot({ path: join(OUT_DIR, `signin-${label}-step-${step}.png`) }).catch(() => {});
  return text;
}

async function isSignedIn(page: Page): Promise<boolean> {
  // Renders only for a live session; signed out it bounces to ServiceLogin.
  await page.goto("https://myaccount.google.com/", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
  await sleep(2_500);
  return page.url().includes("myaccount.google.com");
}

async function main(): Promise<void> {
  const email = process.env.RIG_ACCOUNT_EMAIL || "";
  const password = process.env.RIG_ACCOUNT_PASSWORD || "";
  const profileDir = process.env.RIG_ACCOUNT_PROFILE || "/app/rig-account-profile";
  const label = process.env.RIG_ACCOUNT_LABEL || "rig-account";
  if (!email || !password) throw new Error("RIG_ACCOUNT_EMAIL / RIG_ACCOUNT_PASSWORD must be set");
  log(`signing in ${email} → ${profileDir}`); // The password is never printed.

  await mkdir(profileDir, { recursive: true });
  const xvfb = startXvfb(DISPLAY, "1280x800x24");
  let context: BrowserContext | null = null;
  try {
    await waitForDisplay(DISPLAY);
    const env: Record<string, string> = { DISPLAY };
    for (const [k, v] of Object.entries(process.env)) {
      // Never hand the password down to the browser's environment.
      if (v !== undefined && k !== "DISPLAY" && k !== "RIG_ACCOUNT_PASSWORD") env[k] = v;
    }
    context = await chromium.launchPersistentContext(profileDir, {
      headless: false, // Google rejects signed-in sessions in headless Chromium
      viewport: { width: 1280, height: 800 },
      args: [
        "--no-sandbox",
        "--disable-blink-features=AutomationControlled",
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--hide-crash-restore-bubble",
        "--disable-infobars",
      ],
      ignoreDefaultArgs: ["--enable-automation"],
      env,
    });
    const page = context.pages()[0] ?? (await context.newPage());

    if (await isSignedIn(page)) {
      log("already signed in — nothing to do");
    } else {
      await page.goto("https://accounts.google.com/ServiceLogin?hl=en", {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      });
      await sleep(2_000);
      await trace(page, label, "01-login-page");
      await dismissInterstitials(page);

      // Google ships several variants of this form and the field is not always type="email", so match on any stable
      // handle.
      const emailInput = page
        .locator('#identifierId, input[type="email"], input[name="identifier"], input[autocomplete="username"]')
        .first();
      await emailInput.waitFor({ state: "visible", timeout: 30_000 });
      await emailInput.click();
      await emailInput.type(email, { delay: 55 }); // keystroke cadence, not a paste
      if (!(await click(page, "#identifierNext"))) await click(page, 'button:has-text("Next")');
      await sleep(4_000);
      let text = await trace(page, label, "02-after-email");
      await dismissInterstitials(page);
      const blocked = BLOCK_PHRASES.find((p) => text.includes(p));
      if (blocked) throw new Error(`Google blocked the automated sign-in at the identifier step ("${blocked}")`);
      if (/Couldn't find your Google Account/i.test(text)) {
        throw new Error(`Google does not recognise ${email} — check the address`);
      }

      const pwInput = page
        .locator('input[type="password"], input[name="Passwd"], input[autocomplete="current-password"]')
        .first();
      await pwInput.waitFor({ state: "visible", timeout: 30_000 });
      await pwInput.click();
      await pwInput.type(password, { delay: 55 });
      if (!(await click(page, "#passwordNext"))) await click(page, 'button:has-text("Next")');
      await sleep(6_000);
      text = await trace(page, label, "03-after-password");
      await dismissInterstitials(page);
      const wall = BLOCK_PHRASES.find((p) => text.includes(p));
      if (wall) throw new Error(`Google blocked the automated sign-in after the password ("${wall}")`);
      if (/Wrong password|Couldn't sign you in/i.test(text)) {
        throw new Error("password rejected — check the stored credential");
      }

      // Both apostrophes: Google writes "Verify it’s you" with U+2019.
      if (/2-Step Verification|Verify it.s you|Enter a phone number|Enter the code|Choose how you want to sign in/i.test(text)) {
        throw new Error(
          "Google is challenging this sign-in (phone/2-step verification) — it cannot be automated. " +
            "Fix: Admin console → Directory → Users → this user → Security → " +
            "'Turn off login challenges' (10-minute window), then re-run this script immediately. " +
            "That switch exists for exactly this case: a first sign-in from an unfamiliar " +
            "datacenter IP. Failing that, complete the sign-in by hand over noVNC."
        );
      }

      await sleep(4_000);
      await trace(page, label, "04-post-interstitials");
      await dismissInterstitials(page);
      await trace(page, label, "05-before-verify");
      if (!(await isSignedIn(page))) {
        throw new Error(`sign-in did not stick — landed on ${page.url()}`);
      }
      log("signed in");
    }

    await page.goto("https://meet.google.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await sleep(4_000);
    await dismissInterstitials(page);
    const meetOk = !page.url().includes("accounts.google.com");
    await page.screenshot({ path: join(OUT_DIR, `signin-${label}-meet.png`) }).catch(() => {});
    log(`meet.google.com reachable while signed in: ${meetOk}`);
    if (!meetOk) throw new Error("Meet bounced the session back to sign-in");

    await writeFile(join(profileDir, ".signed-in"), String(Date.now()));
    log(`profile ready at ${profileDir}`);
  } catch (err) {
    if (context) {
      for (const p of context.pages()) {
        await p.screenshot({ path: join(OUT_DIR, `signin-${label}-failure.png`) }).catch(() => {});
      }
    }
    throw err;
  } finally {
    await context?.close().catch(() => {});
    xvfb.kill("SIGTERM");
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[signin] FAILED:", err instanceof Error ? err.message : err);
    console.error("[signin] screenshot (if any): rig/out-tier2/signin-*-failure.png");
    process.exit(1);
  });
