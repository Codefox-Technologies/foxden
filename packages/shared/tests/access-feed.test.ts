/**
 * The access-CHANGE feed (amendments G3).
 *
 * Grants are cached on an app's session at login and only revocations ride the
 * feed today, so a *newly granted* user stays denied until their session expires
 * — 30 days in both apps. The change feed carries additions too, and the fold
 * that consumes it is deliberately not the one `mergeRevocations` uses: that
 * merge keeps the LOWEST cursor on a collision, which is right for an
 * append-only deny-list and would settle `granted → revoked → granted` on
 * `revoked`. Getting this backwards means the console's re-grant silently does
 * nothing, which is the failure the feed exists to prevent.
 */

import { describe, expect, it } from "vitest";
import {
  accessGrantedSchema,
  APP_IDS,
  buildAccessGranted,
  codefoxEventSchema,
  CONTRACT_VERSION,
} from "../src/contracts/events.ts";
import {
  accessChangeEntrySchema,
  accessChangePageSchema,
  accessKey,
  emptyAccessChangeState,
  encodeRevocationCursor,
  mergeAccessChanges,
  mergeRevocations,
  emptyRevocationState,
  projectAccess,
  revocationPageSchema,
  type AccessChangeEntry,
  type AccessChangePage,
} from "../src/contracts/revocations.ts";

const IDN = "idn_alice";
const ORG = "org_acme";
const SERVED_AT = "2026-07-28T09:00:05.000Z";

const granted = (seq: number, id: string, over: Partial<AccessChangeEntry> = {}) =>
  accessChangeEntrySchema.parse({
    kind: "granted",
    cursor: encodeRevocationCursor(seq),
    orgId: ORG,
    id,
    identityId: IDN,
    app: "recall",
    externalUserId: "usr_1",
    grantedAt: "2026-07-28T09:00:00.000Z",
    role: "member",
    expiresAt: null,
    ...over,
  });

const revoked = (seq: number, id: string, over: Partial<AccessChangeEntry> = {}) =>
  accessChangeEntrySchema.parse({
    kind: "revoked",
    cursor: encodeRevocationCursor(seq),
    orgId: ORG,
    id,
    identityId: IDN,
    app: "recall",
    externalUserId: "usr_1",
    revokedAt: "2026-07-28T09:00:00.000Z",
    reason: "grant_revoked",
    ...over,
  });

const page = (entries: AccessChangeEntry[], nextSeq: number): AccessChangePage =>
  accessChangePageSchema.parse({
    entries,
    nextCursor: encodeRevocationCursor(nextSeq),
    servedAt: SERVED_AT,
  });

/** Seeded so a shuffle that breaks the fold fails on every run, not one in ten. */
const shuffled = <T>(items: readonly T[], seed: number): T[] => {
  const out = [...items];
  let state = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
};

/** Merge a list of pages in the given order, from empty. */
const foldPages = (pages: AccessChangePage[]) =>
  pages.reduce(mergeAccessChanges, emptyAccessChangeState());

/** Every way to split entries into pages of one, in every order. */
const permutations = <T>(items: readonly T[]): T[][] => {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) out.push([items[i] as T, ...p]);
  }
  return out;
};

// The projection fold

describe("projectAccess", () => {
  const KEY = accessKey(IDN, "recall");

  it("grant->revoke->grant in any page order projects to granted", () => {
    const entries = [granted(1, "grant_1"), revoked(2, "rev_1"), granted(3, "grant_2")];
    let orders = 0;

    for (const order of permutations(entries)) {
      // Each entry delivered as its own page, in every arrival order — a
      // restarted poller and two overlapping timers produce exactly this.
      const pages = order.map((e) => page([e], Number(e.cursor)));
      expect(projectAccess(foldPages(pages)).get(KEY), order.map((e) => e.id).join(",")).toBe(
        "granted",
      );
      orders++;
    }
    expect(orders).toBe(6);

    // And in one page, whatever order the server listed them in.
    for (let seed = 1; seed <= 25; seed++) {
      expect(projectAccess(foldPages([page(shuffled(entries, seed), 3)])).get(KEY)).toBe("granted");
    }
  });

  it("projection is order-independent over shuffled pages", () => {
    // Three pairs, each ending on a different note: alice/recall re-granted
    // after a revocation, alice/fennec revoked after a grant, bob/recall
    // re-granted. All three must survive any arrival order.
    const entries = [
      granted(1, "grant_1"),
      revoked(2, "rev_1"),
      granted(3, "grant_2"),
      granted(4, "grant_3", { app: "fennec" }),
      revoked(5, "rev_2", { app: "fennec" }),
      revoked(6, "rev_3", { identityId: "idn_bob" }),
      granted(7, "grant_4", { identityId: "idn_bob" }),
    ];
    const pages = entries.map((e) => page([e], Number(e.cursor)));
    const reference = projectAccess(foldPages(pages));

    for (let seed = 1; seed <= 50; seed++) {
      const state = foldPages(shuffled(pages, seed));
      expect(projectAccess(state), `seed ${seed}`).toEqual(reference);
      // The merged state itself is order-independent too, entry order included.
      expect(state, `seed ${seed}`).toEqual(foldPages(pages));
    }

    expect([...reference.entries()].sort()).toEqual([
      [accessKey("idn_alice", "fennec"), "revoked"],
      [accessKey("idn_alice", "recall"), "granted"],
      [accessKey("idn_bob", "recall"), "granted"],
    ]);
  });

  it("takes the highest cursor per pair, in both directions", () => {
    // Stated both ways because the wrong fold — mergeRevocations' lowest-cursor
    // dedup — gets exactly one of them right, and looks correct until a re-grant.
    expect(projectAccess(foldPages([page([granted(1, "g1"), revoked(2, "r1")], 2)])).get(KEY)).toBe(
      "revoked",
    );
    expect(projectAccess(foldPages([page([revoked(1, "r1"), granted(2, "g1")], 2)])).get(KEY)).toBe(
      "granted",
    );
  });

  it("keeps one identity's apps apart, and one app's identities apart", () => {
    const state = foldPages([
      page(
        [
          granted(1, "g1", { app: "recall" }),
          revoked(2, "r1", { app: "fennec" }),
          revoked(3, "r2", { identityId: "idn_bob", app: "recall" }),
        ],
        3,
      ),
    ]);
    const projection = projectAccess(state);
    expect(projection.get(accessKey(IDN, "recall"))).toBe("granted");
    expect(projection.get(accessKey(IDN, "fennec"))).toBe("revoked");
    expect(projection.get(accessKey("idn_bob", "recall"))).toBe("revoked");
    expect(projection.size).toBe(3);
  });

  it("a pair the feed has never mentioned is absent, not granted", () => {
    const projection = projectAccess(emptyAccessChangeState());
    expect(projection.size).toBe(0);
    expect(projection.get(KEY)).toBeUndefined();
    // The caller must read `undefined` as "no fact yet". Spelled out because the
    // alternative reading — absent means allowed — is the fail-open one.
    expect(projection.has(KEY)).toBe(false);
  });

  it("breaks a same-cursor tie deterministically, and toward revoked", () => {
    // Impossible from one bigserial, but "impossible" is not a property: without
    // a total order the answer would depend on iteration order, and a tie must
    // never resolve into access.
    const clash = [granted(7, "x"), revoked(7, "x")];
    for (const order of permutations(clash)) {
      expect(projectAccess(foldPages([page(order, 7)])).get(KEY)).toBe("revoked");
    }
  });
});

// mergeAccessChanges

describe("mergeAccessChanges", () => {
  it("merging the same page twice equals merging it once", () => {
    const p = page([granted(1, "g1"), revoked(2, "r1")], 2);
    const once = mergeAccessChanges(emptyAccessChangeState(), p);
    expect(mergeAccessChanges(once, p)).toEqual(once);
  });

  it("never rewinds the cursor when an old page is replayed", () => {
    const advanced = foldPages([page([granted(1, "g1"), revoked(2, "r1")], 4)]);
    const replayed = mergeAccessChanges(advanced, page([granted(1, "g1")], 1));
    expect(replayed.cursor).toBe(encodeRevocationCursor(4));
    expect(replayed).toEqual(advanced);
  });

  it("a grant and a revocation sharing an id are two entries, not one", () => {
    // Separate append-only tables mean separate id spaces: `7` in each is two
    // unrelated rows. A bare `id` key would drop one of them — and which one it
    // dropped would depend on merge order.
    const state = foldPages([page([granted(5, "7"), revoked(9, "7")], 9)]);
    expect(state.entries).toHaveLength(2);
    expect(projectAccess(state).get(accessKey(IDN, "recall"))).toBe("revoked");
  });

  it("advances on an empty page so a filtered range is not re-scanned forever", () => {
    const state = mergeAccessChanges(emptyAccessChangeState(), page([], 9));
    expect(state.cursor).toBe(encodeRevocationCursor(9));
    expect(state.entries).toEqual([]);
  });
});

// Back-compat is structural: ?kinds= defaults to revoked only

describe("back-compat with a consumer that has never heard of grants", () => {
  /** Exactly what the endpoint serves for the default `?kinds=revoked`. */
  const defaultPage = {
    entries: [
      {
        cursor: encodeRevocationCursor(1),
        orgId: ORG,
        id: "rev_1",
        identityId: IDN,
        app: "recall",
        externalUserId: "usr_1",
        revokedAt: "2026-07-28T09:00:00.000Z",
        reason: "grant_revoked",
      },
    ],
    nextCursor: encodeRevocationCursor(1),
    servedAt: SERVED_AT,
  };

  it("an old consumer parsing only revocationPageSchema still parses a default (kinds=revoked) page", () => {
    const parsed = revocationPageSchema.safeParse(defaultPage);
    expect(parsed.success).toBe(true);
    // …and merges it with the untouched fold, reaching the same state as today.
    const state = mergeRevocations(emptyRevocationState(), revocationPageSchema.parse(defaultPage));
    expect(state.entries).toHaveLength(1);
    expect(state.cursor).toBe(encodeRevocationCursor(1));
  });

  it("the default page carries no kind field at all — nothing new reaches an app that did not ask", () => {
    for (const entry of defaultPage.entries) expect(entry).not.toHaveProperty("kind");
  });

  it("an opted-in consumer's tagged page is the same rows, plus the tag", () => {
    const tagged = accessChangePageSchema.parse({
      ...defaultPage,
      entries: defaultPage.entries.map((e) => ({ ...e, kind: "revoked" })),
    });
    const [taggedEntry] = tagged.entries;
    const [plainEntry] = revocationPageSchema.parse(defaultPage).entries;
    expect(taggedEntry).toEqual({ ...plainEntry, kind: "revoked" });
  });

  it("an untagged entry is refused by the change schema, so a kind is never guessed", () => {
    expect(accessChangePageSchema.safeParse(defaultPage).success).toBe(false);
  });
});

// access.granted, the push half

describe("access.granted", () => {
  const input = {
    grantId: "grant_1",
    orgId: ORG,
    identityId: IDN,
    app: "recall" as const,
    externalUserId: "usr_1",
    grantedAt: "2026-07-28T09:00:00.000Z",
    role: "member",
    emittedAt: "2026-07-28T09:00:01.000Z",
  };

  it("pins the envelope so an emitter cannot get v, source or type wrong", () => {
    expect(buildAccessGranted(input)).toMatchObject({
      v: CONTRACT_VERSION,
      source: "auth",
      type: "access.granted",
      expiresAt: null,
    });
  });

  it("is a member of the event union, so the webhook half works", () => {
    const parsed = codefoxEventSchema.safeParse(buildAccessGranted(input));
    expect(parsed.success).toBe(true);
  });

  it("carries no reason field — a grant needs no justification code", () => {
    // The one field on either schema that would invite free text.
    expect(buildAccessGranted(input)).not.toHaveProperty("reason");
    expect(
      accessGrantedSchema.safeParse({ ...buildAccessGranted(input), reason: "because" }).success,
    ).toBe(true); // unknown keys are stripped, never carried through
    expect(accessGrantedSchema.parse({ ...buildAccessGranted(input), reason: "x" })).not.toHaveProperty(
      "reason",
    );
  });

  it("refuses free text in the role rather than clamping it", () => {
    // A truncated role is worse than a rejected one: cut to fit, it becomes a
    // word the target app either does not know or — worse — does.
    for (const role of ["", "team lead", "owner@acme.com", "a".repeat(65)]) {
      expect(() => buildAccessGranted({ ...input, role }), role).toThrow();
    }
  });

  it("refuses an identifier that does not fit rather than revoking the wrong person", () => {
    expect(() => buildAccessGranted({ ...input, identityId: "idn alice" })).toThrow();
    expect(() => buildAccessGranted({ ...input, identityId: "i".repeat(121) })).toThrow();
    expect(() => buildAccessGranted({ ...input, externalUserId: "" })).toThrow();
  });

  it("keeps a real expiry, and normalizes an absent one to null", () => {
    expect(buildAccessGranted({ ...input, expiresAt: "2026-12-01T00:00:00.000Z" }).expiresAt).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(buildAccessGranted({ ...input, expiresAt: null }).expiresAt).toBeNull();
    expect(buildAccessGranted(input).expiresAt).toBeNull();
  });

  it("accepts the previous contract version, so a rollout is not a flag day", () => {
    expect(
      accessGrantedSchema.safeParse({ ...buildAccessGranted(input), v: 1 }).success,
    ).toBe(true);
    expect(
      accessGrantedSchema.safeParse({ ...buildAccessGranted(input), v: 99 }).success,
    ).toBe(false);
  });
});

describe("accessKey", () => {
  it("round-trips from the right, even for an identityId containing colons", () => {
    // `codeShapedId` permits `:`, so a key is NOT splittable from the left. It
    // is splittable from the right only because every app id is a colon-free
    // member of a closed enum — a property worth asserting, since the whole
    // scheme rests on it.
    for (const app of APP_IDS) {
      expect(app, app).not.toContain(":");
      for (const id of ["idn_1", "idn:weird:1", "idn.a-b", "idn::"]) {
        const key = accessKey(id, app);
        expect(key.slice(key.lastIndexOf(":") + 1), key).toBe(app);
        expect(key.slice(0, key.lastIndexOf(":")), key).toBe(id);
      }
    }
  });

  it("gives distinct keys to distinct valid pairs", () => {
    const ids = ["idn_1", "idn_2", "idn:weird:1"];
    const keys = ids.flatMap((id) => APP_IDS.map((app) => accessKey(id, app)));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
