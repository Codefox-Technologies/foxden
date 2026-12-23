import { beforeEach, describe, expect, it, vi } from "vitest";
import { portalOrigin } from "@/lib/forms/partner-lead";

const server = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock("@/lib/config/env", () => ({ env: () => server.env }));

import { resolveOutboundUrl } from "./outbound";

/** Fennec on a private network, on its own port, as this server's settings name it. */
const FENNEC = "http://crm.office.test:3110";
const lookup = async () => [{ address: "10.0.0.5", family: 4 }];

describe("a delivery to a paired product that listens on its own port", () => {
  beforeEach(() => {
    server.env = { NODE_ENV: "production", FENNEC_ORIGIN: FENNEC };
  });

  it("goes to exactly the paired origin", async () => {
    await expect(resolveOutboundUrl(`${FENNEC}/api/webhooks/website`, lookup)).resolves.toEqual([{ address: "10.0.0.5", family: 4 }]);
  });

  it("refuses a form editor's webhook to another port of Fennec's machine (a port scan, its database, its Docker API)", async () => {
    for (const url of [
      "http://crm.office.test:5432/",
      "http://crm.office.test:2375/containers/json",
      "https://crm.office.test:3110/", // another scheme is another origin
      "http://crm.office.test:3110@crm.office.test:5432/", // the paired address as a user name
      "http://other.office.test:3110/", // the paired port on another host
    ]) {
      await expect(resolveOutboundUrl(url, lookup), url).rejects.toThrow();
    }
  });

  it("keeps the default port for everyone once nothing is paired", async () => {
    server.env = { NODE_ENV: "production", SUITE_EVENTS_PRIVATE_TARGETS: "10.0.0.0/8" };
    await expect(resolveOutboundUrl(FENNEC, lookup)).rejects.toThrow("default port");
  });

  it("frames the partner form over http at that origin only", () => {
    expect(portalOrigin(FENNEC, FENNEC)).toBe(FENNEC);
    expect(() => portalOrigin("http://crm.office.test:8080", FENNEC)).toThrow("https");
    expect(() => portalOrigin(FENNEC)).toThrow("https");
  });
});
