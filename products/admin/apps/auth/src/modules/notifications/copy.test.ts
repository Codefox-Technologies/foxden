import { describe, expect, it } from "vitest";
import * as copy from "./copy";

/**
 * Every template the bell has, rendered with hostile input in every field it takes (product owner: "be
 * careful of what we send people outside of the org"). A display name or an address that reads like an error, a
 * token, a key, a URL, an IP address or markup never reaches a notice: the person becomes their address, or
 * "A new person". The other templates take no free text at all, only an app id and a count.
 */

const HOSTILE = [
  "Error: connect ECONNREFUSED 10.0.0.12:5432",
  "TypeError: Cannot read properties of undefined (reading 'x')\n    at handler (/app/route.ts:12:3)",
  "cfs_9f2kq7w1x8z3m5n0p4r6t2v8y1b3c5d7",
  "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
  // The shape of a signed token, put together here so no token-shaped literal sits in the source for the secret scan to find.
  ["eyJhbGciOiJFZERTQSJ9", "eyJzdWIiOiJpZG5fYSJ9", "c2lnbmF0dXJl"].join("."),
  "https://evil.example/callback?code=abc",
  "192.168.1.20",
  "2001:db8::ff00:42:8329",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
  "<img src=x onerror=alert(1)>",
  "Bearer abc.def.ghi",
  "client_secret=s3cr3t-value",
];

/** The fragments of each hostile string that must never be seen in a notice. */
const MARKERS = ["ECONNREFUSED", "10.0.0.12", "TypeError", "route.ts", "cfs_", "sk-ant", "eyJ", "https://", "evil.example", "192.168", "2001:db8", "Mozilla", "<img", "onerror", "Bearer", "s3cr3t", "client_secret"];

const text = (c: copy.Copy) => `${c.title}\n${c.body ?? ""}`;
const assertClean = (rendered: string) => {
  for (const m of MARKERS) expect(rendered, `leaked ${m}`).not.toContain(m);
  expect(rendered).not.toMatch(/\u2014/);
};

const PERSON_TEMPLATES = [copy.invitationAccepted, copy.joinedByDomain, copy.madeOwnerByDomain];
const APPS = ["fennec", "recall", "corsac", "pampas", "communications", "cape", "library"] as const;

describe("templates that name a person (New people, staff-only)", () => {
  it("name a plain person by name, else by address", () => {
    expect(copy.invitationAccepted({ name: "Ada Lovelace", email: "ada@acme.example" }).title).toBe("Ada Lovelace accepted their invitation");
    expect(copy.joinedByDomain({ name: null, email: "Ada@Acme.example" }).title).toBe("ada@acme.example signed in for the first time");
    expect(copy.madeOwnerByDomain({}).title).toBe("A new person was made a workspace owner by your domain");
  });

  it("never carry hostile text in the name or the address, in any combination", () => {
    for (const template of PERSON_TEMPLATES) {
      for (const bad of HOSTILE) {
        assertClean(text(template({ name: bad, email: bad })));
        assertClean(text(template({ name: bad, email: null })));
        assertClean(text(template({ name: null, email: `${bad}@acme.example` })));
        assertClean(copy.personLabel({ name: bad, email: bad }));
      }
    }
  });

  it("a hostile name falls back to a plain address, and a hostile address to nobody in particular", () => {
    expect(copy.personLabel({ name: HOSTILE[0], email: "ada@acme.example" })).toBe("ada@acme.example");
    expect(copy.personLabel({ name: HOSTILE[2], email: `${HOSTILE[2]}@acme.example` })).toBe("A new person");
  });

  it("keeps ordinary names that merely start like a prefix", () => {
    for (const name of ["Skye Pike", "Pkhakadze Nino", "Errol Flynn", "Seán Ó Briain", "Zoë d'Arcy-Smith"]) expect(copy.personLabel({ name })).toBe(name);
  });

  it("strips control and direction characters, and refuses a name longer than a name", () => {
    expect(copy.personLabel({ name: "Ada\u202e\u0007 Lovelace\n" })).toBe("Ada Lovelace");
    expect(copy.personLabel({ name: "A".repeat(200), email: "ada@acme.example" })).toBe("ada@acme.example");
  });
});

describe("templates with no free text", () => {
  it("are fixed copy around a registry product name and a count, whatever count arrives", () => {
    for (const app of APPS) {
      for (const n of [0, 1, 3, -5, Number.NaN, Number.POSITIVE_INFINITY, 2.7]) {
        for (const c of [copy.productUnreachable(app), copy.productAnswering(app), copy.productNeedsAttention(app, n), copy.aiRefusing(app), copy.deliveryFailing(n)]) {
          assertClean(text(c));
          expect(text(c)).not.toMatch(/NaN|Infinity|-\d/);
        }
      }
    }
    for (const c of [copy.assistantConnected(), copy.agentKeyCreated(), copy.agentClientCreated()]) assertClean(text(c));
  });

  it("the security templates name no account and no address", () => {
    for (const c of [copy.assistantConnected(), copy.agentKeyCreated(), copy.agentClientCreated()]) expect(text(c)).not.toMatch(/@/);
  });

  it("read as the review list says", () => {
    expect(copy.productUnreachable("fennec")).toEqual({ title: "Fennec CRM stopped answering Admin", body: "Restart it from its row on Products. People using it cannot reach it until it is back." });
    expect(copy.productAnswering("fennec").title).toBe("Fennec CRM is answering Admin again");
    expect(copy.productNeedsAttention("corsac", 1).title).toBe("Corsac Sign needs attention: 1 setup item");
    expect(copy.productNeedsAttention("corsac", 2).title).toBe("Corsac Sign needs attention: 2 setup items");
    expect(copy.aiRefusing("recall").title).toBe("Arctic Meet's AI calls are being refused");
  });
});
