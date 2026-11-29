import { describe, expect, it } from "vitest";
import { checkDomain, hostsUnder } from "./dns";

const table = (records: Record<string, string[]>) => async (host: string) => {
  const found = records[host];
  if (!found) throw new Error("ENOTFOUND");
  return found;
};

describe("checking a domain before the suite moves to it", () => {
  it("names each installed product under the domain, once", () => {
    const hosts = hostsUnder("northstar.example", ["management", "fennec", "corsac"]);
    expect(hosts).toHaveLength(3);
    for (const host of hosts) expect(host.endsWith(".northstar.example")).toBe(true);
  });

  it("is ready only when every name points at this server", async () => {
    const [admin, crm] = hostsUnder("northstar.example", ["management", "fennec"]);
    const here = await checkDomain("northstar.example", ["management", "fennec"], "old.example", table({ "old.example": ["203.0.113.7"], [admin!]: ["203.0.113.7"], [crm!]: ["203.0.113.7"] }));
    expect(here.ready).toBe(true);
    expect(here.hosts.map((host) => host.state)).toEqual(["here", "here"]);

    const partly = await checkDomain("northstar.example", ["management", "fennec"], "old.example", table({ "old.example": ["203.0.113.7"], [admin!]: ["198.51.100.9"] }));
    expect(partly.ready).toBe(false);
    expect(partly.hosts.map((host) => host.state)).toEqual(["elsewhere", "missing"]);
  });

  it("compares with an address when the server is reached by one, and says found when it cannot compare", async () => {
    const [admin] = hostsUnder("northstar.example", ["management"]);
    const byAddress = await checkDomain("northstar.example", ["management"], "203.0.113.7", table({ [admin!]: ["203.0.113.7"] }));
    expect(byAddress.hosts[0]!.state).toBe("here");
    const unknown = await checkDomain("northstar.example", ["management"], null, table({ [admin!]: ["203.0.113.7"] }));
    expect(unknown.hosts[0]!.state).toBe("found");
    expect(unknown.ready).toBe(true);
  });

  it("is ready on one wildcard record, and names a product whose own record wins elsewhere", async () => {
    const apps = ["management", "fennec"] as const;
    const [admin, crm] = hostsUnder("northstar.example", apps);
    const records = { "old.example": ["203.0.113.7"], "probe-x.northstar.example": ["203.0.113.7"] };
    const wild = await checkDomain("northstar.example", apps, "old.example", table(records), () => "probe-x");
    expect(wild.wildcard).toEqual({ host: "*.northstar.example", state: "here", found: ["203.0.113.7"] });
    expect(wild.ready).toBe(true);

    const old = await checkDomain("northstar.example", apps, "old.example", table({ ...records, [crm!]: ["198.51.100.9"] }), () => "probe-x");
    expect(old.ready).toBe(false);
    expect(old.hosts.map((h) => [h.host, h.state])).toEqual([[admin, "missing"], [crm, "elsewhere"]]);

    const none = await checkDomain("northstar.example", apps, "old.example", table({ "old.example": ["203.0.113.7"] }), () => "probe-x");
    expect(none.wildcard.state).toBe("missing");
    expect(none.ready).toBe(false);
  });
});
