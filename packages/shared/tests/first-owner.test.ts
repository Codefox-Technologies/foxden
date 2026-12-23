import { describe, expect, it, vi } from "vitest";
import { firstSignIn, ownerNameToTake, setupComesFirst } from "../src/auth/first-owner.ts";

/** An install as `firstSignIn` sees it: who is in it, and whether somebody else gets in while the lock is waited for. */
function install(opts: { people?: string[]; joinsMeanwhile?: string } = {}) {
  const people = [...(opts.people ?? [])];
  const execute = vi.fn(async () => {
    if (opts.joinsMeanwhile) people.push(opts.joinsMeanwhile);
  });
  const db = { transaction: (run: (tx: unknown) => Promise<unknown>) => run({ execute }) };
  const claim = vi.fn(async (_tx: unknown, owner: { email: string; name: string | null }) => {
    people.push(owner.email);
    return owner;
  });
  const signIn = (email: string, more: { name?: string; admitted?: boolean; ownerEmail?: string } = {}) =>
    firstSignIn(db as never, { email, ownerEmail: "Owner@acme.test", isSetUp: async () => people.length > 0, claim, ...more });
  return { people, execute, claim, signIn };
}

describe("firstSignIn", () => {
  it("makes the owner the first admin, with the name their door gave", async () => {
    const it = install();
    expect(await it.signIn("owner@acme.test", { name: "Olive" })).toEqual({ kind: "first_admin", user: { email: "owner@acme.test", name: "Olive" } });
    expect(it.execute).toHaveBeenCalledOnce();
  });

  it("refuses anybody else before the owner, and makes nobody", async () => {
    const it = install();
    expect(await it.signIn("ruth@acme.test")).toEqual({ kind: "not_owner" });
    expect(it.people).toEqual([]);
  });

  it("lets in somebody Foxden Admin vouches for, the owner's account made first and never as them", async () => {
    const it = install();
    expect(await it.signIn("ruth@acme.test", { name: "Ruth", admitted: true })).toEqual({ kind: "ordinary" });
    expect(it.people).toEqual(["owner@acme.test"]);
    expect(it.claim).toHaveBeenCalledWith(expect.anything(), { email: "owner@acme.test", name: null });
    // The owner's own sign-in afterwards is ordinary: they are already in.
    expect(await it.signIn("owner@acme.test", { name: "Olive", admitted: true })).toEqual({ kind: "ordinary" });
    expect(it.claim).toHaveBeenCalledOnce();
  });

  it("makes nobody twice when the owner gets in while somebody vouched for waits for the lock", async () => {
    const it = install({ joinsMeanwhile: "owner@acme.test" });
    expect(await it.signIn("ruth@acme.test", { admitted: true })).toEqual({ kind: "ordinary" });
    expect(it.claim).not.toHaveBeenCalled();
  });

  it("still waits when no owner is named: there is nobody to make", async () => {
    const it = install();
    expect(await it.signIn("ruth@acme.test", { admitted: true, ownerEmail: " " })).toEqual({ kind: "not_owner" });
    expect(it.people).toEqual([]);
  });
});

describe("ownerNameToTake", () => {
  const owner = { email: "owner@acme.test", name: "Olive Hart" };
  it("gives the owner their name over the start of their address, and over nothing else", () => {
    expect(ownerNameToTake({ name: "owner" }, owner, "Owner@acme.test")).toBe("Olive Hart");
    expect(ownerNameToTake({ name: "Liv" }, owner, "owner@acme.test")).toBeNull();
    expect(ownerNameToTake({ name: "owner" }, { ...owner, name: null }, "owner@acme.test")).toBeNull();
    expect(ownerNameToTake({ name: "Owner" }, owner, "owner@acme.test", "Owner")).toBe("Olive Hart");
  });
  it("touches nobody but the owner", () => {
    expect(ownerNameToTake({ name: "ruth" }, { email: "ruth@acme.test", name: "Ruth" }, "owner@acme.test")).toBeNull();
    expect(ownerNameToTake({ name: "owner" }, owner, undefined)).toBeNull();
  });
});

describe("setupComesFirst", () => {
  it("is false only where Foxden Admin signs people in and the owner is named", () => {
    expect(setupComesFirst({ by: "sign_in", door: "codefox", owner: "owner@acme.test" })).toBe(false);
    expect(setupComesFirst({ by: "sign_in", door: "google", owner: "owner@acme.test" })).toBe(true);
    expect(setupComesFirst({ by: "no_owner", door: "codefox" })).toBe(true);
    expect(setupComesFirst({ by: "password" })).toBe(true);
  });
});
