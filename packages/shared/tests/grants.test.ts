/**
 * Per-app grants: the enforcement tri-state, the home-org guard, and the role
 * vocabulary (amendments G2 and G8).
 *
 * `evaluateAccess` is pure and takes its clock as an argument, so the mode
 * contract can be *proved* rather than sampled: the table below is every
 * (mode × grant-shape) pair that exists, not a selection of interesting ones.
 */

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACCESS_DENY_CODES,
  APP_ROLE_VOCABULARY,
  CLIENT_GRANTABLE,
  HOME_ORG_ONLY_APPS,
  evaluateAccess,
  grantableApps,
  isGrantable,
  isRoleValid,
  type AccessDenyCode,
  type EnforcementMode,
  type OrgKind,
} from "../src/auth/grants.ts";
import { APP_IDS } from "../src/contracts/events.ts";
import type { AppGrant } from "../src/tenancy/store.ts";

const NOW = new Date("2026-07-28T12:00:00.000Z");
const BEFORE = "2026-07-01T00:00:00.000Z";
const AFTER = "2026-12-01T00:00:00.000Z";

const grant = (over: Partial<AppGrant> = {}): AppGrant => ({
  app: "recall",
  role: "member",
  grantedAt: BEFORE,
  revokedAt: null,
  ...over,
});

// The mode contract, exhaustively

const MODES: EnforcementMode[] = ["off", "shadow", "enforce"];

/** Every grant shape, with the code enforcement must produce for each. */
const SHAPES: { label: string; grant: AppGrant | null; expect: AccessDenyCode | null }[] = [
  { label: "no grant at all", grant: null, expect: "no_grant" },
  { label: "live, perpetual", grant: grant(), expect: null },
  { label: "live, not yet expired", grant: grant({ expiresAt: AFTER }), expect: null },
  { label: "live, expiresAt null", grant: grant({ expiresAt: null }), expect: null },
  { label: "revoked in the past", grant: grant({ revokedAt: BEFORE }), expect: "grant_revoked" },
  { label: "revoked at this instant", grant: grant({ revokedAt: NOW.toISOString() }), expect: "grant_revoked" },
  { label: "revocation scheduled later", grant: grant({ revokedAt: AFTER }), expect: null },
  { label: "expired", grant: grant({ expiresAt: BEFORE }), expect: "grant_expired" },
  { label: "expiring at this instant", grant: grant({ expiresAt: NOW.toISOString() }), expect: "grant_expired" },
  { label: "starts later", grant: grant({ grantedAt: AFTER }), expect: "grant_not_yet_active" },
  { label: "starts at this instant", grant: grant({ grantedAt: NOW.toISOString() }), expect: null },
  { label: "revoked AND expired", grant: grant({ revokedAt: BEFORE, expiresAt: BEFORE }), expect: "grant_revoked" },
  { label: "malformed grantedAt", grant: grant({ grantedAt: "not-a-date" }), expect: "grant_not_yet_active" },
  { label: "malformed revokedAt", grant: grant({ revokedAt: "not-a-date" }), expect: "grant_revoked" },
  { label: "malformed expiresAt", grant: grant({ expiresAt: "not-a-date" }), expect: "grant_expired" },
];

describe("evaluateAccess mode contract", () => {
  it("only enforce can ever deny — proved over every (mode, grant shape) pair", () => {
    let pairs = 0;
    for (const mode of MODES) {
      for (const shape of SHAPES) {
        const decision = evaluateAccess({ grant: shape.grant, mode, now: NOW, app: null });
        const where = `${mode}/${shape.label}`;

        if (mode === "enforce") {
          expect(decision.allow, where).toBe(shape.expect === null);
        } else {
          expect(decision.allow, where).toBe(true);
        }
        pairs++;
      }
    }
    expect(pairs).toBe(MODES.length * SHAPES.length);
  });

  it("shadow reports what enforce would have done, without acting on it", () => {
    for (const shape of SHAPES) {
      const shadow = evaluateAccess({ grant: shape.grant, mode: "shadow", now: NOW, app: null });
      const enforce = evaluateAccess({ grant: shape.grant, mode: "enforce", now: NOW, app: null });

      expect(shadow.allow, shape.label).toBe(true);
      expect(shadow.wouldDeny, shape.label).toBe(enforce.wouldDeny);
      expect(shadow.reason, shape.label).toBe(enforce.reason);
      expect(shadow.reason, shape.label).toBe(shape.expect);
    }
  });

  it("off reports wouldDeny=false because it did not evaluate, not because it approved", () => {
    for (const shape of SHAPES) {
      // Including the shapes enforce refuses outright: `off` must not be read as
      // evidence, so it says nothing rather than something reassuring.
      expect(evaluateAccess({ grant: shape.grant, mode: "off", now: NOW, app: null }), shape.label).toEqual({
        allow: true,
        wouldDeny: false,
        reason: null,
      });
    }
  });

  it("enforce denies exactly when it says it would, and allows with no reason", () => {
    for (const shape of SHAPES) {
      const d = evaluateAccess({ grant: shape.grant, mode: "enforce", now: NOW, app: null });
      expect(d.allow, shape.label).toBe(!d.wouldDeny);
      expect(d.reason, shape.label).toBe(shape.expect);
      if (d.allow) expect(d.reason, shape.label).toBeNull();
      if (d.reason !== null) expect(ACCESS_DENY_CODES).toContain(d.reason);
    }
  });

  it("a grant for a different app is refused when the app is named", () => {
    // A grant lifted off a session claim is not self-evidently for the app
    // reading it; checking the pair costs one comparison.
    const recallGrant = grant({ app: "recall" });
    expect(evaluateAccess({ grant: recallGrant, mode: "enforce", now: NOW, app: "fennec" })).toEqual({
      allow: false,
      wouldDeny: true,
      reason: "grant_app_mismatch",
    });
    expect(evaluateAccess({ grant: recallGrant, mode: "enforce", now: NOW, app: "recall" }).allow).toBe(
      true,
    );
  });

  it("a malformed timestamp denies rather than silently allowing", () => {
    // Every comparison against NaN is false, so the naive `at < Date.parse(x)`
    // would evaluate to false for garbage and fall through to "allowed".
    for (const field of ["grantedAt", "revokedAt", "expiresAt"] as const) {
      const d = evaluateAccess({
        grant: grant({ [field]: "2026-99-99T99:99:99Z" }),
        mode: "enforce",
        now: NOW,
        app: null,
      });
      expect(d.allow, field).toBe(false);
    }
  });
});

// The home-org guard (G2)

const ORG_KINDS: OrgKind[] = ["home", "client"];

describe("home-org-only apps", () => {
  it("granting fennec to a client-org identity is refused (cross-org app grant)", () => {
    // Fennec has no tenancy columns — `getDeal` is `where(eq(deals.id, id))`
    // with no org predicate — so a fennec session reads every deal, contact and
    // note Codefox holds, including other clients'. A fennec grant to a client
    // identity is access to *our* CRM, not to theirs.
    expect(isGrantable("fennec", "client")).toBe(false);
    expect(isGrantable("fennec", "home")).toBe(true);
  });

  it("granting management to a client-org identity is refused for the same reason", () => {
    expect(isGrantable("management", "client")).toBe(false);
    expect(isGrantable("management", "home")).toBe(true);
  });

  it("names every app, and a client org gets only the apps decided client-grantable", () => {
    // An allow-list, not a deny-list: a new app id is home-only until someone writes it in.
    expect(Object.keys(CLIENT_GRANTABLE).sort()).toEqual([...APP_IDS].sort());
    expect([...HOME_ORG_ONLY_APPS].sort()).toEqual(["cape", "corsac", "fennec", "management", "pampas"]);
    expect(grantableApps("client")).toEqual(APP_IDS.filter((app) => CLIENT_GRANTABLE[app]));
  });

  it("is total and correct over every (app, orgKind) pair", () => {
    let pairs = 0;
    for (const app of APP_IDS) {
      for (const orgKind of ORG_KINDS) {
        const expected = orgKind === "home" || !HOME_ORG_ONLY_APPS.includes(app);
        expect(isGrantable(app, orgKind), `${app}/${orgKind}`).toBe(expected);
        // The home org may hold anything; a client org may hold only the apps
        // that are not on the list. Stated the second way so a bad edit to
        // HOME_ORG_ONLY_APPS cannot make both sides agree wrongly.
        if (orgKind === "client" && HOME_ORG_ONLY_APPS.includes(app)) {
          expect(isGrantable(app, orgKind), `${app}/${orgKind}`).toBe(false);
        }
        pairs++;
      }
    }
    expect(pairs).toBe(APP_IDS.length * ORG_KINDS.length);
  });

  it("names only apps that exist, so a typo cannot silently disable the guard", () => {
    // `HOME_ORG_ONLY_APPS: readonly AppId[]` catches this at compile time; the
    // runtime check catches a cast, and reads as the intent it protects.
    for (const app of HOME_ORG_ONLY_APPS) expect(APP_IDS).toContain(app);
    expect([...HOME_ORG_ONLY_APPS].sort()).toEqual(["cape", "corsac", "fennec", "management", "pampas"]);
  });

  it("grantableApps lists exactly what a grant form may offer", () => {
    expect(grantableApps("home")).toEqual([...APP_IDS]);
    expect(grantableApps("client")).toEqual(
      APP_IDS.filter((a) => !HOME_ORG_ONLY_APPS.includes(a)),
    );
    for (const orgKind of ORG_KINDS) {
      for (const app of grantableApps(orgKind)) expect(isGrantable(app, orgKind)).toBe(true);
    }
  });
});

// The role vocabulary (G8)

describe("per-app role vocabulary", () => {
  it("a role outside the app own vocabulary is refused", () => {
    // Arctic and Fennec both say `admin` — the same word, independently
    // declared, still not mapped: each is checked against its own list. `owner`
    // is the console's own word (`management`) and belongs to no product; it
    // was Fennec's until migration 0059 renamed it, and this row is what would
    // have caught this file being left behind.
    expect(isRoleValid("recall", "admin")).toBe(true);
    expect(isRoleValid("fennec", "admin")).toBe(true);
    expect(isRoleValid("fennec", "owner")).toBe(false);
    // Fennec's team-seeing member; the word is Fennec's alone.
    expect(isRoleValid("fennec", "manager")).toBe(true);
    expect(isRoleValid("recall", "manager")).toBe(false);
    expect(isRoleValid("corsac", "manager")).toBe(false);
    expect(isRoleValid("recall", "owner")).toBe(false);
    expect(isRoleValid("management", "owner")).toBe(true);
    expect(isRoleValid("recall", "superuser")).toBe(false);
  });

  it("is case-sensitive, so one role cannot end up stored under two spellings", () => {
    expect(isRoleValid("recall", "Admin")).toBe(false);
    expect(isRoleValid("recall", "ADMIN")).toBe(false);
    expect(isRoleValid("fennec", "Admin")).toBe(false);
  });

  it("refuses the empty string and whitespace", () => {
    for (const app of APP_IDS) {
      for (const role of ["", " ", "\t", "member "]) {
        expect(isRoleValid(app, role), `${app}/${JSON.stringify(role)}`).toBe(false);
      }
    }
  });

  it("covers every app, and no app borrows another's words", () => {
    expect(Object.keys(APP_ROLE_VOCABULARY).sort()).toEqual([...APP_IDS].sort());
    for (const app of APP_IDS) {
      for (const role of APP_ROLE_VOCABULARY[app]) {
        expect(isRoleValid(app, role), `${app}/${role}`).toBe(true);
      }
    }
    // Every (app, role-from-some-other-app) pair is accepted only if that app
    // independently declares the same word.
    for (const app of APP_IDS) {
      for (const other of APP_IDS) {
        for (const role of APP_ROLE_VOCABULARY[other]) {
          expect(isRoleValid(app, role), `${app} <- ${other}/${role}`).toBe(
            APP_ROLE_VOCABULARY[app].includes(role),
          );
        }
      }
    }
  });

  it("pulse admits with the two suite words and nothing else", () => {
    // Pulse joined central sign-in on 2026-09-28. The grant only admits: Pulse's
    // own membership role decides what a person can do, so the words are the
    // suite's two and `owner` (the console's word) stays refused.
    expect(APP_ROLE_VOCABULARY.pulse).toEqual(["admin", "member"]);
    expect(isRoleValid("pulse", "member")).toBe(true);
    expect(isRoleValid("pulse", "owner")).toBe(false);
  });
});

// Dependency boundary — the runtime graph, not a grep

const SRC = new URL("../src/", import.meta.url);

/** Strip comments so a specifier quoted in prose is not mistaken for an import. */
const decomment = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/**
 * Specifiers a module pulls in **at run time**: `import type` and `export type`
 * statements are erased by `isolatedModules` before anything executes or is
 * bundled, so they are not edges in this graph.
 */
function valueImportsOf(relPath: string): string[] {
  const source = decomment(readFileSync(new URL(relPath, SRC), "utf8"));
  const out: string[] = [];

  const withFrom = /\b(import|export)((?:(?!\bfrom\b)[\s\S])*?)\bfrom\s*["']([^"']+)["']/g;
  for (const m of source.matchAll(withFrom)) {
    const body = m[2] ?? "";
    if (/^\s+type\b/.test(body)) continue; // `import type` / `export type`
    out.push(m[3] as string);
  }
  // Side-effect imports (`import "x"`) have no `from` and are always value edges.
  for (const m of source.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push(m[1] as string);

  return out;
}

/** Resolve a relative specifier against the importing file, src-relative. */
function resolveRel(fromRel: string, spec: string): string {
  const url = new URL(spec, new URL(fromRel, SRC));
  return url.href.slice(SRC.href.length);
}

const FORBIDDEN = (spec: string): boolean =>
  spec === "zod" ||
  spec === "server-only" ||
  spec === "next" ||
  spec === "next-auth" ||
  spec.startsWith("next/") ||
  spec.startsWith("next-auth/") ||
  spec.startsWith("@auth/");

describe("package boundaries", () => {
  it("nothing reachable from tenancy/index imports zod, next-auth, next or server-only", () => {
    // Stronger than grepping the two directories: it follows the graph, so a
    // hop through `contracts` or `auth` is caught wherever it is added. Type-only
    // edges are excluded because they do not exist after compilation — which is
    // exactly what makes `tenancy/store.ts`'s `import type { AppId }` safe.
    const seen = new Set<string>();
    const offenders: string[] = [];
    const queue = ["tenancy/index.ts"];

    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (seen.has(file)) continue;
      seen.add(file);

      for (const spec of valueImportsOf(file)) {
        if (spec.startsWith(".")) {
          queue.push(resolveRel(file, spec));
        } else if (FORBIDDEN(spec)) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }

    expect(offenders).toEqual([]);
    // The walk must actually have walked — a parser that matches nothing would
    // pass this test while proving nothing.
    expect([...seen].sort()).toEqual(["tenancy/domains.ts", "tenancy/index.ts", "tenancy/store.ts"]);
  });

  it("the parser it relies on really does distinguish type-only edges", () => {
    // tenancy/store.ts names contracts/events.ts in an `import type`. If that
    // line ever becomes a value import, the walk above must see it — so assert
    // both halves here rather than trusting the regex silently.
    const source = readFileSync(new URL("tenancy/store.ts", SRC), "utf8");
    expect(source).toContain('import type { AppId } from "../contracts/events.ts"');
    // Both of that file's imports are type-only, so it has no runtime edges at
    // all — including the one to contracts.
    expect(valueImportsOf("tenancy/store.ts")).toEqual([]);
    // And the parser is not simply blind: the same specifier written as a value
    // import, in `auth/grants.ts`, is picked up.
    expect(valueImportsOf("auth/grants.ts")).toContain("../contracts/events.ts");
    expect(valueImportsOf("tenancy/index.ts")).toEqual(["./domains.ts", "./store.ts"]);
  });

  it("every internal specifier names a file that exists, so a bundler can resolve it", () => {
    // The amendments' buildability finding: `./domains.js` typechecks and runs
    // under tsx while resolving to nothing under Turbopack, webpack or bare Node.
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) =>
      f.endsWith(".ts"),
    );
    const bad: string[] = [];
    for (const file of files) {
      const source = decomment(readFileSync(new URL(file, SRC), "utf8"));
      for (const m of source.matchAll(/\bfrom\s*["'](\.[^"']*)["']/g)) {
        const spec = m[1] as string;
        // `.cjs` names the plain-Node build helper (build/next-symlink.cjs), which
        // next.config.mjs must load without TypeScript; it is a literal file too.
        if (!spec.endsWith(".ts") && !spec.endsWith(".cjs")) bad.push(`${file} -> ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
