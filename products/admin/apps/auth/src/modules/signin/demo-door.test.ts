import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

/**
 * The demo door hands the console to whoever presses it, so nothing that sets up a real console may ever
 * turn it on: not Admin's production compose and not `foxden init`'s manifest. Only the playground's
 * shared demo (products/cloud/playground/suite.compose.yml) names it.
 */
const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const state = vi.hoisted(() => ({ door: "demo@example.com" as string | undefined, playground: "on" as string | undefined }));
vi.mock("@/config/env", () => ({ env: () => ({ ADMIN_DEMO_SIGNIN_EMAIL: state.door, ADMIN_PLAYGROUND: state.playground }) }));
vi.mock("@/modules/identities/service", () => ({ findByEmail: async () => null }));
vi.mock("@/modules/orgs/service", () => ({ getOrg: async () => null }));

const { demoDoorEmail, isDemoVisitor, maySetUp } = await import("./demo-door");

describe("ADMIN_DEMO_SIGNIN_EMAIL", () => {
  it("is never set by Admin's production compose", () => {
    expect(read("../../../docker-compose.deploy.yml")).not.toContain("ADMIN_DEMO_SIGNIN_EMAIL");
  });

  it("is never written by foxden init", () => {
    expect(read("../../../../../../../tools/foxden/manifests/management.yaml")).not.toContain("ADMIN_DEMO_SIGNIN_EMAIL");
  });
});

describe("ADMIN_PLAYGROUND", () => {
  it("keeps the door shut unless the server says it is a playground", () => {
    state.door = "demo@example.com";
    state.playground = undefined;
    expect(demoDoorEmail()).toBeNull();
    expect(isDemoVisitor({ email: "demo@example.com" })).toBe(false);
    state.playground = "on";
    expect(demoDoorEmail()).toBe("demo@example.com");
  });
});

describe("the demo's visitor", () => {
  const owner = (email: string) => ({ email, role: "owner" });

  it("is whoever is signed in as the door's one person, and only while the door is on", () => {
    state.door = "demo@example.com";
    expect(isDemoVisitor(owner("demo@example.com"))).toBe(true);
    expect(isDemoVisitor(owner("Demo@Example.com "))).toBe(true);
    expect(isDemoVisitor(owner("someone@example.com"))).toBe(false);
    expect(isDemoVisitor(null)).toBe(false);
    state.door = undefined;
    expect(isDemoVisitor(owner("demo@example.com"))).toBe(false);
  });

  it("may not change sign-in, email, AI keys, products or the server, though the seed made them an Owner", () => {
    state.door = "demo@example.com";
    expect(maySetUp(owner("demo@example.com"))).toBe(false);
    expect(maySetUp(owner("someone@example.com"))).toBe(true);
    expect(maySetUp({ email: "someone@example.com", role: "member" })).toBe(false);
    state.door = undefined;
    expect(maySetUp(owner("demo@example.com"))).toBe(true);
  });

  it("is refused by every server action that writes, because the guard is central and deny-by-default", () => {
    const appDir = fileURLToPath(new URL("../../app", import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        return entry.isDirectory() ? files(path) : /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
      });
    const optedIn: string[] = [];
    let scanned = 0;
    for (const file of files(appDir)) {
      const source = readFileSync(file, "utf8");
      if (!/^["']use server["']/m.test(source)) continue;
      expect(source, `${file} exports only async functions`).not.toMatch(/^export (const|let|var|class) /m);
      for (const chunk of source.split(/\nexport async function /).slice(1)) {
        const name = chunk.slice(0, chunk.indexOf("(")).trim();
        const body = chunk.split(/\n(?=export |\/\*\*)/)[0]!;
        scanned += 1;
        // The raw guards let a demo visitor through: a server action reaches them only by way of the gate.
        expect(body, `${name} calls requireOwner or requireAdmin directly; use ownerGate or adminGate`).not.toMatch(/require(Owner|Admin)\(/);
        if (/\/console\)\//.test(file.replaceAll("\\", "/"))) {
          expect(body, `${name} has no ownerGate or adminGate`).toMatch(/\b(owner|admin)Gate\(/);
        }
        if (/demoMayUse:\s*true/.test(body)) optedIn.push(name);
      }
    }
    expect(scanned).toBeGreaterThan(40);
    // Only these may be used by the demo's visitor: a read, and revoking a key scoped to the demo's own.
    expect(optedIn.sort()).toEqual(["readProductRolesAction", "revokeMcpKeyAction"]);

    const actions = read("../../app/(console)/actions.ts");
    const keys = actions.slice(actions.indexOf("export async function revokeMcpKeyAction(")).split("\nexport ")[0]!;
    expect(keys, "revokeMcpKeyAction scopes the visitor to the demo's own keys").toContain(
      'admin.role === "owner" && !isDemoVisitor(admin) ? undefined : admin.identityId',
    );
    expect(read("../../app/profile/actions.ts")).toContain("isDemoVisitor(identity)");
    expect(read("../../app/api/settings/updates/route.ts")).toContain("isDemoVisitor(admin)");
  });
});
