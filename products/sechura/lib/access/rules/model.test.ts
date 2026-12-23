import { describe, expect, it } from "vitest";
import { audienceWithin, covers, type Audience, type PrincipalFacts } from "./model";

const B1 = "11111111-1111-7111-8111-111111111111";
const B2 = "22222222-2222-7222-8222-222222222222";
const p = (kind: PrincipalFacts["kind"], role: PrincipalFacts["role"] = null, bundles: string[] = []): PrincipalFacts => ({ kind, role, bundleIds: new Set(bundles) });
const everyone = (except: Audience["except"] = []): Audience => ({ appliesTo: null, except });

describe("audiences (C25)", () => {
  it("cover only staff people; except takes them back out; bundles count for members only", () => {
    const a: Audience = { appliesTo: ["role:member", `bundle:${B1}`], except: ["kind:guest"] };
    expect(covers(a, p("member", "member"))).toBe(true);
    expect(covers(a, p("member", "admin"))).toBe(false);
    expect(covers(a, p("member", "admin", [B1]))).toBe(true);
    expect(covers(a, p("guest", null, [B1]))).toBe(false);
    for (const k of ["automation", "public", "client"] as const) expect(covers(everyone(), p(k))).toBe(false);
    expect(covers(everyone(["role:admin"]), p("agent"))).toBe(true);
    expect(covers(everyone([`bundle:${B2}`]), p("member", "member", [B2]))).toBe(false);
  });

  it("containment holds for every possible principal, whoever joins a bundle later", () => {
    // Hidden from everyone but admins ⊇ hidden from guests.
    expect(audienceWithin([{ appliesTo: ["kind:guest"], except: [] }], [everyone(["role:admin"])])).toBe(true);
    // Hidden from everyone except admins and Finance is NOT within "everyone except admins": the reverse is.
    expect(audienceWithin([everyone(["role:admin", `bundle:${B1}`])], [everyone(["role:admin"])])).toBe(true);
    expect(audienceWithin([everyone(["role:admin"])], [everyone(["role:admin", `bundle:${B1}`])])).toBe(false);
    expect(audienceWithin([everyone(["role:admin", `bundle:${B1}`])], [everyone(["role:admin", `bundle:${B2}`])])).toBe(false);
    // Several rules on the input: their union must be within the output's union.
    expect(audienceWithin([{ appliesTo: ["kind:guest"], except: [] }, { appliesTo: ["kind:agent"], except: [] }], [{ appliesTo: ["kind:guest", "kind:agent"], except: [] }])).toBe(true);
    expect(audienceWithin([{ appliesTo: ["kind:guest"], except: [] }], [])).toBe(false);
    expect(audienceWithin([], [])).toBe(true);
  });
});
