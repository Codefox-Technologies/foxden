import { describe, expect, it } from "vitest";
import { ACTIVITY_KEYS, activityLabel, activityTone } from "@/lib/activity-words";
import { CONTROL_OPS } from "./contract";
import { buildOp, endedAction, movedAdminOrigin, OpRefused } from "./ops";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const products = ["fennec", "corsac"];
const name = (id: string) => id;

describe("buildOp", () => {
  it("never logs a secret, and sends a client as its pair", () => {
    const built = buildOp(form({ op: "suite-set", "fact:GOOGLE_CLIENT_ID": "abc.apps", "fact:GOOGLE_CLIENT_SECRET": "s3cret" }), products, name);
    expect(built.params).toEqual({ values: { GOOGLE_CLIENT_ID: "abc.apps", GOOGLE_CLIENT_SECRET: "s3cret" } });
    expect(JSON.stringify(built.logged)).not.toContain("s3cret");
    expect(built.logged).toEqual({ values: { GOOGLE_CLIENT_ID: "abc.apps", GOOGLE_CLIENT_SECRET: "set" } });
  });

  it("refuses half a client, an empty form and a fact the console does not set", () => {
    expect(() => buildOp(form({ op: "suite-set", "fact:GOOGLE_CLIENT_ID": "abc" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "suite-set" }), products, name)).toThrow("at least one");
    // A key outside the list is not read at all, so the form is empty.
    expect(() => buildOp(form({ op: "suite-set", "fact:APP_SECRET": "x" }), products, name)).toThrow("at least one");
  });

  it("takes only products this server has, and every product only where the operation allows it", () => {
    expect(buildOp(form({ op: "restart", product: "fennec" }), products, name).params).toEqual({ product: "fennec" });
    expect(() => buildOp(form({ op: "restart", product: "all" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "restart", product: "pulse" }), products, name)).toThrow(OpRefused);
    expect(buildOp(form({ op: "backup-run", product: "all" }), products, name).params).toEqual({ product: "all" });
    expect(buildOp(form({ op: "update-auto", product: "corsac", on: "true" }), products, name).params).toEqual({ product: "corsac", on: true });
  });

  it("checks a sender and a domain before the server is asked", () => {
    expect(() => buildOp(form({ op: "email-set", from: "not an address" }), products, name)).toThrow(OpRefused);
    const mail = buildOp(form({ op: "email-set", from: "Northstar <hello@northstar.example>", apiKey: "re_123" }), products, name);
    expect(mail.logged).toEqual({ apiKey: "set", from: "Northstar <hello@northstar.example>" });
    expect(() => buildOp(form({ op: "domain-set", domain: "http://x" }), products, name)).toThrow(OpRefused);
    expect(buildOp(form({ op: "domain-set", domain: "Company.COM" }), products, name).params).toEqual({ domain: "company.com" });
  });

  it("takes an off-site destination as typed fields, and never logs the key", () => {
    const fields = { op: "backup-offsite-set", provider: "s3", bucket: "northstar-backups", prefix: "suite", endpoint: "https://s3.eu-central-1.amazonaws.com", region: "eu-central-1", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "wJalr/secret" };
    const built = buildOp(form(fields), products, name);
    expect(built.params).toMatchObject({ provider: "s3", bucket: "northstar-backups", prefix: "suite", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "wJalr/secret" });
    expect(JSON.stringify(built.logged)).not.toContain("AKIAEXAMPLE");
    expect(JSON.stringify(built.logged)).not.toContain("wJalr");
    // Nothing that could become a remote string of its own: a provider off the list, a bucket with a colon, a plain http endpoint.
    expect(() => buildOp(form({ ...fields, provider: "sftp" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ ...fields, bucket: ":s3,access_key_id=x:bucket" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ ...fields, endpoint: "http://example.com" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ ...fields, secretAccessKey: "" }), products, name)).toThrow(OpRefused);
    expect(buildOp(form({ op: "backup-offsite-clear" }), products, name).params).toEqual({});
  });

  it("adds only a product the server does not have", () => {
    expect(buildOp(form({ op: "product-add", product: "pampas" }), products, name).params).toEqual({ product: "pampas" });
    expect(() => buildOp(form({ op: "product-add", product: "fennec" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "product-add", product: "pampas; rm -rf /" }), products, name)).toThrow(OpRefused);
  });

  it("captcha keys: the provider and both keys go to the server together, and the secret never reaches the log", () => {
    const built = buildOp(form({ op: "captcha-set", product: "fennec", provider: "hcaptcha", siteKey: "site-key", secret: "the-secret" }), products, name);
    expect(built.params).toEqual({ product: "fennec", provider: "hcaptcha", siteKey: "site-key", secret: "the-secret" });
    expect(JSON.stringify(built.logged)).not.toContain("the-secret");
    expect(built.doing).toContain("restarting");
    expect(() => buildOp(form({ op: "captcha-set", product: "fennec", provider: "recaptcha", siteKey: "a", secret: "b" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "captcha-set", product: "fennec", provider: "turnstile", siteKey: "a", secret: "" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "captcha-set", product: "fennec", provider: "turnstile", siteKey: "a b", secret: "c" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "captcha-set", product: "nope", provider: "turnstile", siteKey: "a", secret: "c" }), products, name)).toThrow(OpRefused);
    expect(buildOp(form({ op: "captcha-clear", product: "fennec" }), products, name).params).toEqual({ product: "fennec" });
  });

  it("logs every operation as asked for, with words for how it ends, and never as done before it is", () => {
    const forms: Record<(typeof CONTROL_OPS)[number], Record<string, string>> = {
      "suite-set": { "fact:ALLOWED_EMAIL_DOMAINS": "northstar.example" },
      "email-set": { from: "hello@northstar.example" },
      "domain-set": { domain: "northstar.example" },
      "link-set": {},
      "config-set": { product: "fennec", key: "PHONE_REGION", value: "GB" },
      "config-unset": { product: "fennec", key: "PHONE_REGION" },
      restart: { product: "fennec" },
      update: { product: "all" },
      "update-auto": { product: "fennec", on: "true" },
      "backup-run": { product: "all" },
      "people-to-admin": { product: "fennec" },
      "backup-offsite-set": { provider: "s3", bucket: "northstar-backups", accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret" },
      "backup-offsite-clear": {},
      "product-add": { product: "pampas" },
      "captcha-set": { product: "fennec", provider: "turnstile", siteKey: "site", secret: "secret" },
      "captcha-clear": { product: "fennec" },
    };
    const asked = CONTROL_OPS.map((op) => buildOp(form({ op, ...forms[op] }), products, name).action);
    expect(new Set(asked).size).toBe(CONTROL_OPS.length);
    for (const action of asked) {
      expect(action).toMatch(/^server\.[a-z_]+_requested$/);
      const finished = endedAction(action, "done")!;
      const failed = endedAction(action, "failed")!;
      expect([action, finished, failed].filter((key) => !ACTIVITY_KEYS.includes(key))).toEqual([]);
      // The asking never reads as the outcome: its words differ from both endings, and say nothing was done yet.
      expect(activityLabel(action)).not.toBe(activityLabel(finished));
      expect(activityLabel(action)).toMatch(/asked/i);
      expect(activityLabel(action)).not.toMatch(/\b(saved|cleared|changed|set|stopped|started|connected|handed)$/i);
      expect([activityTone(action), activityTone(finished), activityTone(failed)]).toEqual(["neutral", "good", "bad"]);
    }
    expect(activityLabel("server.setting_save_requested")).toBe("Asked to save a product setting");
    expect(activityLabel("server.setting_save_failed")).toBe("Product setting could not be saved");
    // A row written under the old key, when the job started, reads as asked for too.
    expect(activityLabel("server.setting_saved")).toBe("Asked to save a product setting");
    expect(endedAction("grant.created", "done")).toBeNull();
  });

  it("works out where Admin answers after a move: its own name under the new domain", () => {
    expect(movedAdminOrigin("admin.203-0-113-7.sslip.io", "203.0.113.7.nip.io")).toBe("https://admin.203.0.113.7.nip.io");
    expect(movedAdminOrigin("Console.Old.Example", " Company.COM ")).toBe("https://console.company.com");
    // Nowhere to move from or to: an address that is not a name, or a domain that is not one.
    expect(movedAdminOrigin("localhost", "company.com")).toBeNull();
    expect(movedAdminOrigin("127.0.0.1", "company.com")).toBeNull();
    expect(movedAdminOrigin("admin.company.com", "https://evil.example/x")).toBeNull();
    expect(movedAdminOrigin("admin.company.com", "evil.example/@admin")).toBeNull();
  });

  it("refuses an operation it does not know", () => {
    expect(() => buildOp(form({ op: "rm -rf" }), products, name)).toThrow(OpRefused);
  });

  it("saves and clears a product's own setting, and never logs what it was set to", () => {
    const built = buildOp(form({ op: "config-set", product: "fennec", key: "PHONE_REGION", value: " GB " }), products, name);
    expect(built.params).toEqual({ product: "fennec", key: "PHONE_REGION", value: "GB" });
    expect(built.logged).toEqual({ product: "fennec", key: "PHONE_REGION", value: "set" });
    expect(buildOp(form({ op: "config-unset", product: "fennec", key: "PHONE_REGION" }), products, name).params).toEqual({ product: "fennec", key: "PHONE_REGION" });
    expect(() => buildOp(form({ op: "config-set", product: "fennec", key: "phone region", value: "x" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "config-set", product: "fennec", key: "PHONE_REGION", value: "" }), products, name)).toThrow(OpRefused);
    expect(() => buildOp(form({ op: "config-set", product: "pulse", key: "PHONE_REGION", value: "x" }), products, name)).toThrow(OpRefused);
  });
});
