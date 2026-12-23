import { expect, test } from "bun:test";
import { planOp, type Box } from "../../src/control/ops.ts";
import { loadManifest } from "../../src/manifest/load.ts";

/** What Admin may set on the server: whoever takes over Admin, or steers an Owner's assistant, gets a changed setting and no more. */
const IDS = ["management", "fennec", "library", "cape", "corsac", "recall"] as const;
const box = { installed: IDS.map((id) => ({ manifest: loadManifest(id), env: new Map<string, string>() })) } as unknown as Box;
const set = (product: string, key: string, value: string) => planOp("config-set", { product, key, value }, box);

test("the web cannot set what the box's scripts work on, or what the products trust", () => {
  const refused: Array<[string, string, string]> = [
    ["fennec", "BOX_POSTGRES", "foxden-postgres"],
    ["library", "BACKUP_FILES_SOURCE", "s3:files"],
    ["library", "LIBRARY_S3_BUCKET", "files"],
    ["library", "LIBRARY_S3_ENDPOINT", "https://files.example.com"],
    ["cape", "CAPE_DATA_DIR", "/srv/cape"],
    ["fennec", "CODEFOX_AUTH_ISSUER", "https://admin.example.com"],
    ["management", "FENNEC_ORIGIN", "https://crm.example.com"],
    ["management", "CODEFOX_APEX", "example.com"],
    ["management", "ANTHROPIC_BASE_URL", "https://ai.example.com"],
    ["management", "SUITE_EVENTS_PRIVATE_TARGETS", "10.0.0.1"],
  ];
  for (const [product, key, value] of refused) expect(set(product, key, value), key).toMatchObject({ ok: false, error: expect.stringContaining("not set from the web") });
  expect(planOp("config-unset", { product: "fennec", key: "CODEFOX_AUTH_ISSUER" }, box)).toMatchObject({ ok: false });
});

test("nor write a value a shell on the box would run", () => {
  for (const value of ["a[$(id)]", "`id`", "${ id; }"]) expect(set("recall", "EXPECTED_BOT_INSTANCES", value), value).toMatchObject({ ok: false });
  expect(planOp("suite-set", { values: { ALLOWED_EMAIL_DOMAINS: "$(id).example.com" } }, box)).toMatchObject({ ok: false });
});

test("an ordinary setting is still set", () => {
  for (const [product, key, value] of [["recall", "EXPECTED_BOT_INSTANCES", "3"], ["library", "BACKUP_KEEP_DAYS", "30"], ["corsac", "EMBED_ALLOWED_ORIGINS", "https://example.com"], ["recall", "BRAND_MARK_URL", "https://example.com/mark.png"]] as const) {
    expect(set(product, key, value), key).toMatchObject({ ok: true });
  }
});
