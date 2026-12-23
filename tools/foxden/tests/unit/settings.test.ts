/** An app's settings as a person reads them: what is set, what else there is, and what one is for. */
import { describe, expect, test } from "bun:test";
import { run as settings } from "../../src/commands/config.ts";
import { run as explain } from "../../src/commands/env.ts";
import { aboutKeys } from "../../src/env/about.ts";
import { INSTALLABLE_IDS, loadManifest } from "../../src/manifest/load.ts";
import { stripSgr } from "../support/ansi.ts";
import { captureConsole } from "../support/capture.ts";
import { PIPE_CAPS, TTY_CAPS } from "../support/caps.ts";
import { FakeFs } from "../support/fake-runner.ts";

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const FILE = [`APP_SECRET=${SECRET}`, "BACKUP_KEEP_DAYS=30", "PAMPAS_ORIGIN=https://forms.acme.com", `CORSAC_API_KEY=csk_${SECRET}`, "LEFT_OVER=from years ago", "# RESEND_API_KEY=", ""].join("\n");

async function said(work: () => Promise<number>): Promise<string> {
  const seen = captureConsole({ eol: true });
  try {
    expect(await work()).toBe(0);
    return stripSgr(seen.out.join(""));
  } finally {
    seen.restore();
  }
}

const list = (...args: string[]) => {
  const fs = new FakeFs();
  fs.seed("/opt/codefox-crm/.env", FILE, 0o600);
  return said(() => settings(["--product", "fennec", "list", ...args], { fs, caps: PIPE_CAPS }));
};

describe("an app's settings", () => {
  test("the ones that are a choice come first, then foxden's own, then what the app does not read; a secret stays hidden", async () => {
    const text = await list();
    const at = ["BACKUP_KEEP_DAYS", "Made or worked out by foxden", "APP_SECRET", "PAMPAS_ORIGIN", "CORSAC_API_KEY", "Not read by Customers", "LEFT_OVER"].map((word) => text.indexOf(word));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("RESEND_API_KEY");
  });

  test("the ones it can have besides are named with what they are for", async () => {
    const text = await list("--absent");
    expect(text.replace(/\s+/g, " ")).toContain(`RESEND_API_KEY ${aboutKeys(loadManifest("fennec")).get("RESEND_API_KEY")}`);
    expect(text).not.toContain("BACKUP_KEEP_DAYS");
  });

  test("every setting of every app says what it is for", () => {
    for (const id of INSTALLABLE_IDS) {
      const manifest = loadManifest(id);
      const about = aboutKeys(manifest);
      expect([...manifest.env.map((row) => row.key), ...manifest.unmanaged].filter((key) => !about.has(key) && !key.includes("PULSE") && key !== "TYPESAFE_API_KEY"), id).toEqual([]);
    }
  });

  test("one is explained in words to a person, and as the same document as before to a script", async () => {
    const at = (caps: typeof TTY_CAPS, ...args: string[]) => {
      let text = "";
      return said(() => explain(["GOOGLE_CLIENT_ID", ...args], { caps, write: (s) => void (text += s), emit: (doc) => void (text += JSON.stringify(doc)) })).then(() => stripSgr(text));
    };
    const person = await at(TTY_CAPS);
    expect(person).toContain("a setting of");
    expect(person).toContain("https://console.cloud.google.com/apis/credentials");
    expect(person).toContain("foxden settings set GOOGLE_CLIENT_ID value");
    expect(JSON.parse(await at(PIPE_CAPS)).products.find((p: { product: string }) => p.product === "management")).toMatchObject({ kind: "prompted", who: "person" });
    expect(JSON.parse(await at(PIPE_CAPS, "--json"))).toMatchObject({ ok: true, key: "GOOGLE_CLIENT_ID" });
  });
});
