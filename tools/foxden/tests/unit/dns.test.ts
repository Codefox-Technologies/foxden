import { describe, expect, test } from "bun:test";
import { dnsResolverVia, parseDigTxt, type DnsResolver } from "../../src/adapters/dns.ts";
import type { CommandRunner } from "../../src/ports/runner.ts";

describe("dnsResolverVia — TXT asked on the box", () => {
  const box = (result: { code: number; stdout: string; stderr?: string }) => {
    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(argv: string[]) {
        calls.push(argv);
        return { stderr: "", ...result };
      },
    };
    return { runner, calls };
  };
  const never: DnsResolver = {
    resolveA: async () => { throw new Error("the laptop was asked"); },
    resolveTxt: async () => { throw new Error("the laptop was asked"); },
  };

  test("parseDigTxt rejoins a record's strings, skips CNAME hops, decodes dig's escapes", () => {
    const out = 'alias.example.\n"v=spf1 include:_spf.google.com" " ~all"\n"k=rsa; p=AB\\"C\\059"\n';
    expect(parseDigTxt(out)).toEqual(["v=spf1 include:_spf.google.com ~all", 'k=rsa; p=AB"C;']);
    expect(parseDigTxt("")).toEqual([]);
  });

  test("runs dig on the box as an argv, and a no-output answer is 'no record', not 'could not ask'", async () => {
    const b = box({ code: 0, stdout: "" });
    expect(await dnsResolverVia(b.runner, never).resolveTxt("_dmarc.acme.io", 3000)).toEqual([]);
    expect(b.calls[0]).toEqual(["dig", "+short", "+time=3", "+tries=1", "TXT", "_dmarc.acme.io"]);
  });

  test("dig's 'no servers could be reached' (exit 9) is null — the check warns instead of failing", async () => {
    expect(await dnsResolverVia(box({ code: 9, stdout: "" }).runner, never).resolveTxt("acme.io")).toBeNull();
  });

  test("a box without dig falls back to resolving here", async () => {
    const here: DnsResolver = { resolveA: async () => null, resolveTxt: async () => ["from-here"] };
    expect(await dnsResolverVia(box({ code: 127, stdout: "" }).runner, here).resolveTxt("acme.io")).toEqual(["from-here"]);
  });

  test("the A record is read here, through the fallback, never by dig on the box", async () => {
    const b = box({ code: 0, stdout: "" });
    const here: DnsResolver = { resolveA: async () => ["203.0.113.7"], resolveTxt: async () => null };
    expect(await dnsResolverVia(b.runner, here).resolveA("meet.acme.io")).toEqual(["203.0.113.7"]);
    expect(b.calls).toHaveLength(0);
  });

  test("one name is asked once per run, however many products share the domain", async () => {
    const b = box({ code: 0, stdout: '"v=spf1 -all"\n' });
    const dns = dnsResolverVia(b.runner, never);
    await Promise.all([dns.resolveTxt("acme.io"), dns.resolveTxt("acme.io"), dns.resolveTxt("acme.io")]);
    expect(b.calls.length).toBe(1);
  });
});
