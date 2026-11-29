import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/password/route";
import { getDb } from "@/lib/db/client";
import { createPasswordLink } from "@/lib/people/people";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";

/**
 * Security review: the set-your-password route hashed the new password with argon2 (memory
 * and CPU on purpose) before it looked at the token, and nothing limited how often a stranger could
 * ask. It now spends nothing on a link that is not live, and takes the login door's rate limit.
 */

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => (value ? jar.set(name, value) : jar.delete(name)),
    delete: (name: string) => jar.delete(name),
  }),
}));

const hashed = vi.hoisted(() => ({ count: 0 }));
vi.mock("@codefox/shared/auth/password.ts", async (actual) => {
  const real = await actual<typeof import("@codefox/shared/auth/password.ts")>();
  return { ...real, hashPassword: (password: string) => (hashed.count++, real.hashPassword(password)) };
});

let ip = 0;
const post = (token: string, from: string) => {
  const form = new FormData();
  form.set("token", token);
  form.set("password", "a long enough password");
  return POST(new Request("http://localhost/api/auth/password", { method: "POST", body: form, headers: { "x-forwarded-for": from } }));
};
const where = (res: Response) => new URL(res.headers.get("location")!).pathname + new URL(res.headers.get("location")!).search;

beforeEach(() => {
  hashed.count = 0;
  jar.clear();
});

describe("POST /api/auth/password", () => {
  it("hashes nothing for a link that is not live", async () => {
    const res = await post("not-a-real-link", `198.51.100.${++ip}`);
    expect(where(res)).toBe("/password/not-a-real-link");
    expect(hashed.count).toBe(0);
  });

  it("sets the password and signs the person in from a live link", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const person = await seedPerson(org);
    const token = await createPasswordLink(getDb(), admin, person.id);
    const res = await post(token, `198.51.100.${++ip}`);
    expect(where(res)).toBe("/");
    expect(hashed.count).toBe(1);
    expect(jar.size).toBe(1);
  });

  it("limits how often one address may try, as the login door does", async () => {
    const from = `198.51.100.${++ip}`;
    for (let i = 0; i < 10; i++) expect(where(await post(`guess-${i}`, from))).toBe(`/password/guess-${i}`);
    expect(where(await post("guess-10", from))).toBe("/password/guess-10?error=too_many");
    expect(hashed.count).toBe(0);
  });
});
