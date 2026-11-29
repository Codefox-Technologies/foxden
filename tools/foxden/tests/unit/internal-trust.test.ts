import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { INTERNAL_ROOT_PATH, mergeTrustOverride, TRUST_MARKER, trustOverride } from "../../src/stack/internal-trust.ts";

describe("mergeTrustOverride", () => {
  test("a first write, and a rerun that only adds a host, are trustOverride's text", () => {
    expect(mergeTrustOverride(null, ["app"], ["admin.example.com"])).toBe(trustOverride(["app"], ["admin.example.com"]));
    const before = trustOverride(["app", "control"], ["admin.example.com"]);
    const hosts = ["admin.example.com", "cape.example.com"];
    expect(mergeTrustOverride(before, ["app", "control"], hosts)).toBe(trustOverride(["app", "control"], hosts));
  });

  test("adding an app keeps what Admin's file already held", () => {
    // Written by an earlier init, then given a mirror's host, a setting and a service of the operator's.
    const held = [
      TRUST_MARKER,
      "services:",
      "  app:",
      '    extra_hosts: ["admin.example.com:host-gateway", "registry.lan:10.0.0.5"]',
      `    environment: { NODE_EXTRA_CA_CERTS: ${INTERNAL_ROOT_PATH}, CAPE_DIAL: "1" }`,
      `    volumes: ["${INTERNAL_ROOT_PATH}:${INTERNAL_ROOT_PATH}:ro", "/srv/extra:/extra:ro"]`,
      "    mem_limit: 2g",
      "  backup:",
      "    environment: [BACKUP_KEEP=14]",
      "",
    ].join("\n");
    const out = mergeTrustOverride(held, ["app", "control"], ["admin.example.com", "cape.example.com"]);
    expect(out.startsWith(`${TRUST_MARKER}\n`)).toBe(true);
    const doc = parse(out) as { services: Record<string, Record<string, unknown>> };
    expect(doc.services.app).toEqual({
      extra_hosts: ["admin.example.com:host-gateway", "cape.example.com:host-gateway", "registry.lan:10.0.0.5"],
      environment: { NODE_EXTRA_CA_CERTS: INTERNAL_ROOT_PATH, CAPE_DIAL: "1" },
      volumes: [`${INTERNAL_ROOT_PATH}:${INTERNAL_ROOT_PATH}:ro`, "/srv/extra:/extra:ro"],
      mem_limit: "2g",
    });
    expect(doc.services.backup).toEqual({ environment: ["BACKUP_KEEP=14"] });
    expect(doc.services.control?.extra_hosts).toEqual(["admin.example.com:host-gateway", "cape.example.com:host-gateway"]);
    // And a second run changes nothing.
    expect(mergeTrustOverride(out, ["app", "control"], ["admin.example.com", "cape.example.com"])).toBe(out);
  });

  test("the list form of environment gets Node's pointer once", () => {
    const held = `${TRUST_MARKER}\nservices:\n  app:\n    environment: [A=1, NODE_EXTRA_CA_CERTS=/old.crt]\n`;
    const doc = parse(mergeTrustOverride(held, ["app"], ["a.example.com"])) as { services: { app: { environment: string[] } } };
    expect(doc.services.app.environment).toEqual(["A=1", `NODE_EXTRA_CA_CERTS=${INTERNAL_ROOT_PATH}`]);
  });
});
