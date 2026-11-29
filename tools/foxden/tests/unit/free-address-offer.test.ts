/**
 * FL-51: the installer offers Codefox's free address only where Codefox says it is giving them out. An outside
 * install (its Admin has no hosted-name service) and Codefox's own while the service is off answer no, and the
 * person is asked for their own domain, with help that names no free address.
 */
import { describe, expect, test } from "bun:test";
import { freeAddressGiven } from "../../src/commands/init/address.ts";
import { NO_DOMAIN_HELP, NO_DOMAIN_HELP_WITH_FREE, STEPS, offerFreeAddress } from "../../src/commands/init/steps.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { CAPS_INTERACTIVE } from "../support/init-caps.ts";

function answering(respond: () => Response | Promise<Response>) {
  const asked: string[] = [];
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0]) => {
    asked.push(String(input));
    return respond();
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

const ISSUER = { FOXDEN_ISSUER: "https://admin.example.com" };
const given = (fetch: typeof globalThis.fetch, env: Record<string, string> = ISSUER) =>
  freeAddressGiven({ localFs: new FakeFs(), env, caps: CAPS_INTERACTIVE, fetch });

describe("freeAddressGiven: only a clear yes offers the free address", () => {
  test("asks the issuer's hosted-names route, and a yes is a yes", async () => {
    const svc = answering(() => Response.json({ giving: true }));
    expect(await given(svc.fetch, { FOXDEN_ISSUER: "https://admin.example.com" })).toBe(true);
    expect(svc.asked).toEqual(["https://admin.example.com/api/cli/hosted-names"]);
  });

  test("giving false, an Admin older than the question (405), a 503, a body that is not JSON: all no", async () => {
    expect(await given(answering(() => Response.json({ giving: false })).fetch)).toBe(false);
    expect(await given(answering(() => new Response("", { status: 405 })).fetch)).toBe(false);
    expect(await given(answering(() => Response.json({ error: "not_configured" }, { status: 503 })).fetch)).toBe(false);
    expect(await given(answering(() => new Response("<html>")).fetch)).toBe(false);
    expect(await given(answering(() => Response.json({ giving: "yes" })).fetch)).toBe(false);
  });

  test("an unreachable Codefox is a no, never a throw", async () => {
    expect(await given(answering(() => Promise.reject(new TypeError("fetch failed"))).fetch)).toBe(false);
  });

  test("a build that names no console (every one but Codefox's release) asks nobody", async () => {
    const svc = answering(() => Response.json({ giving: true }));
    expect(await given(svc.fetch, {})).toBe(false);
    expect(svc.asked).toEqual([]);
  });

  test("an issuer that is not https is never asked", async () => {
    const svc = answering(() => Response.json({ giving: true }));
    expect(await given(svc.fetch, { FOXDEN_ISSUER: "http://admin.example.com" })).toBe(false);
    expect(svc.asked).toEqual([]);
  });
});

describe("the domain question's help names the free address only where it was offered", () => {
  const domain = (steps: readonly (typeof STEPS)[number][]) => steps.find((s) => s.id === "domain")!;

  test("as registered: one way forward, your own domain", () => {
    expect(domain(STEPS).validate("none")).toBe(NO_DOMAIN_HELP);
    expect(NO_DOMAIN_HELP).not.toContain("hosted");
    expect(NO_DOMAIN_HELP).not.toContain("free");
  });

  test("offered: the free address is way 1, and a real domain still validates", () => {
    const offered = offerFreeAddress(STEPS);
    expect(domain(offered).validate("none")).toBe(NO_DOMAIN_HELP_WITH_FREE);
    expect(NO_DOMAIN_HELP_WITH_FREE).toContain("--address hosted");
    expect(domain(offered).validate("meet.example.com")).toBeNull();
    expect(offered.find((s) => s.id === "address")!.defaultValue).toBe("hosted");
    expect(STEPS.find((s) => s.id === "address")!.defaultValue).toBe("own");
  });
});
