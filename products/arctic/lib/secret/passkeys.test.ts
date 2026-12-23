import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRpId, NO_PASSKEY_HERE, unlockGroups, type RpContext } from "./client";
import { addPasskey, b64, createVault, isVaultRecord, unb64, type VaultPasskey } from "./vault";

/**
 * Passkeys made for one RP ID (`PASSKEY_RP_ID`, a hosted Foxden's shared address) keep opening the vault after Arctic
 * moves to the customer's own domain, through WebAuthn Related Origin Requests.
 */

vi.mock("server-only", () => ({}));

const SHARED = "meet.acme.foxden.codefox.ai";
const OWN = "meet.acme.com";
const at = (host: string, configured: string | null, related: boolean): RpContext => ({ configured, host, related });
const pk = (credentialId: string, rpId?: string): VaultPasskey => ({ credentialId, wrapped: "w", addedAt: "t", ...(rpId ? { rpId } : {}) });

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("PLAYGROUND_MODE", "");
  vi.stubEnv("PASSKEY_RP_ID", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("which RP ID a new passkey is made for", () => {
  it("is the configured one on its own address", () => expect(createRpId(at(SHARED, SHARED, false))).toBe(SHARED));
  it("is the configured one on another address when the browser has related origins", () =>
    expect(createRpId(at(OWN, SHARED, true))).toBe(SHARED));
  it("is this address when the browser has no related origins", () => expect(createRpId(at(OWN, SHARED, false))).toBe(OWN));
  it("is this address with nothing configured", () => expect(createRpId(at(OWN, null, true))).toBe(OWN));
});

describe("which passkeys an unlock asks for", () => {
  it("groups by RP ID, configured first; a passkey saved without one was made at the configured RP ID", () => {
    const groups = unlockGroups([pk("own", OWN), pk("legacy"), pk("shared", SHARED), pk("old", "meet.old.com")], at(OWN, SHARED, true));
    expect(groups).toEqual([
      { rpId: SHARED, ids: ["legacy", "shared"] },
      { rpId: OWN, ids: ["own"] },
    ]);
  });
  it("leaves out the configured RP ID's passkeys when the browser has no related origins", () => {
    expect(unlockGroups([pk("legacy"), pk("own", OWN)], at(OWN, SHARED, false))).toEqual([{ rpId: OWN, ids: ["own"] }]);
    expect(unlockGroups([pk("legacy")], at(OWN, SHARED, false))).toEqual([]);
  });
  it("reads a passkey saved without one as this address when nothing is configured", () => {
    expect(unlockGroups([pk("legacy")], at(OWN, null, false))).toEqual([{ rpId: OWN, ids: ["legacy"] }]);
  });
});

/** A browser on `host` whose authenticator holds the given passkeys; `related` is what getClientCapabilities says. */
function browser(host: string, related: boolean | undefined, held: Record<string, ArrayBuffer>, vaultResponse: unknown) {
  const puts: unknown[] = [];
  vi.stubGlobal("location", { hostname: host });
  if (related !== undefined) vi.stubGlobal("PublicKeyCredential", { getClientCapabilities: async () => ({ relatedOrigins: related }) });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") puts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(init?.method === "PUT" ? { ok: true } : vaultResponse), { status: 200 });
    }),
  );
  const cred = (id: string, extensions: unknown) => ({ rawId: unb64(id).buffer, getClientExtensionResults: () => extensions });
  const get = vi.fn(async ({ publicKey }: CredentialRequestOptions) => {
    const allowed = (publicKey!.allowCredentials ?? []).map((c) => b64(new Uint8Array(c.id as ArrayBuffer)));
    const id = allowed.find((a) => held[`${publicKey!.rpId}/${a}`]);
    if (!id) throw new DOMException("No passkey", "NotAllowedError");
    return cred(id, { prf: { results: { first: held[`${publicKey!.rpId}/${id}`] } } });
  });
  const create = vi.fn(async ({ publicKey }: CredentialCreationOptions) => {
    const id = b64(crypto.getRandomValues(new Uint8Array(16)));
    held[`${publicKey!.rp.id}/${id}`] = crypto.getRandomValues(new Uint8Array(32)).buffer;
    return cred(id, { prf: { enabled: true } });
  });
  vi.stubGlobal("navigator", { credentials: { get, create } });
  return { get, create, puts };
}

const prf = () => crypto.getRandomValues(new Uint8Array(32)).buffer;

describe("unlocking and adding passkeys in the browser", () => {
  beforeEach(() => vi.resetModules());

  it("asks the configured RP ID first, then this address, and opens with the passkey found there", async () => {
    const [legacyOut, ownOut] = [prf(), prf()];
    const made = await createVault("u1", { credentialId: "bGVnYWN5", prfOutput: legacyOut, rpId: SHARED });
    delete made.record.passkeys[0].rpId; // as every passkey made before PASSKEY_RP_ID
    const record = await addPasskey("u1", made.record, made.vault, "b3du", ownOut, OWN);
    // This authenticator holds only the passkey made here (say, in Firefox before).
    const { get } = browser(OWN, true, { [`${OWN}/b3du`]: ownOut }, { vault: record, userId: "u1", rpId: SHARED });
    const client = await import("./client");
    await client.loadSecretVault();
    await client.unlockWithPasskey();
    expect(get.mock.calls.map(([o]) => o.publicKey!.rpId)).toEqual([SHARED, OWN]);
    // Only an open vault can wrap itself under a new recovery code.
    await expect(client.newSecretRecoveryCode()).resolves.toMatch(/^[0-9A-Z]{4}-/);
  });

  it("says so in plain words when this browser can use none of the passkeys here", async () => {
    const made = await createVault("u1", { credentialId: "bGVnYWN5", prfOutput: prf(), rpId: SHARED });
    delete made.record.passkeys[0].rpId;
    const { get } = browser(OWN, undefined, {}, { vault: made.record, userId: "u1", rpId: SHARED });
    const client = await import("./client");
    await client.loadSecretVault();
    await expect(client.unlockWithPasskey()).rejects.toThrow(NO_PASSKEY_HERE);
    expect(get).not.toHaveBeenCalled();
  });

  it("makes a passkey for the configured RP ID, and records it, when this browser can use it here", async () => {
    const { create, puts } = browser(OWN, true, {}, { vault: null, userId: "u1", rpId: SHARED });
    const client = await import("./client");
    await client.loadSecretVault();
    await client.setUpSecretVault("a@acme.com");
    expect(create.mock.calls[0][0].publicKey!.rp.id).toBe(SHARED);
    expect((puts[0] as { vault: { passkeys: VaultPasskey[] } }).vault.passkeys[0].rpId).toBe(SHARED);
  });

  it("makes it for this address, and records that, when it cannot", async () => {
    const { create, puts } = browser(OWN, false, {}, { vault: null, userId: "u1", rpId: SHARED });
    const client = await import("./client");
    await client.loadSecretVault();
    await client.setUpSecretVault("a@acme.com");
    await client.addSecretPasskey("a@acme.com");
    expect(create.mock.calls.map(([o]) => o.publicKey!.rp.id)).toEqual([OWN, OWN]);
    expect((puts[1] as { vault: { passkeys: VaultPasskey[] } }).vault.passkeys.map((p) => p.rpId)).toEqual([OWN, OWN]);
  });
});

describe("the vault record", () => {
  const record = async (rpId?: unknown) => {
    const { record: r } = await createVault("u1", { credentialId: "Y3JlZA", prfOutput: prf(), rpId: SHARED });
    if (rpId === undefined) delete r.passkeys[0].rpId;
    else (r.passkeys[0] as { rpId: unknown }).rpId = rpId;
    return r;
  };

  it("is accepted with a passkey's RP ID and without one", async () => {
    expect(isVaultRecord(await record(SHARED))).toBe(true);
    expect(isVaultRecord(await record())).toBe(true);
  });

  it("is refused with an RP ID that is not a bare hostname", async () => {
    for (const junk of ["https://meet.acme.com", "meet.acme.com:443", "meet acme", "", 42, null, "MEET.ACME.COM"]) {
      expect(isVaultRecord(await record(junk)), String(junk)).toBe(false);
    }
  });

  it("is refused by the server with a junk RP ID, and saved with a good one", async () => {
    const { putVaultRoute } = await import("./handlers");
    const ctx = { userId: "u-put", orgId: "o1" } as never;
    const put = async (rpId?: unknown) =>
      (await putVaultRoute(ctx, new Request("https://x/api/secret/vault", { method: "PUT", body: JSON.stringify({ vault: await record(rpId) }) }))).status;
    expect(await put("https://evil.example")).toBe(400);
    expect(await put(OWN)).toBe(200);
    expect(await put()).toBe(200);
  });
});

describe("GET /api/secret/vault", () => {
  const rpIdOf = async () => {
    const { getVaultRoute } = await import("./handlers");
    return ((await (await getVaultRoute({ userId: "u-get", orgId: "o1" } as never)).json()) as { rpId: unknown }).rpId;
  };

  it("names the configured RP ID", async () => {
    vi.stubEnv("PASSKEY_RP_ID", ` ${SHARED.toUpperCase()} `);
    expect(await rpIdOf()).toBe(SHARED);
  });
  it("is null when it is unset or not a bare hostname", async () => {
    expect(await rpIdOf()).toBeNull();
    vi.stubEnv("PASSKEY_RP_ID", `https://${SHARED}`);
    expect(await rpIdOf()).toBeNull();
  });
});

describe("/.well-known/webauthn", () => {
  const ask = async () => (await import("@/app/.well-known/webauthn/route")).GET();

  it("names Arctic's address and the RP ID's own", async () => {
    vi.stubEnv("PASSKEY_RP_ID", SHARED);
    vi.stubEnv("APP_URL", `https://${OWN}/`);
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ origins: [`https://${OWN}`, `https://${SHARED}`] });
  });

  it("names the address once before a move", async () => {
    vi.stubEnv("PASSKEY_RP_ID", SHARED);
    vi.stubEnv("APP_URL", `https://${SHARED}`);
    expect(await (await ask()).json()).toEqual({ origins: [`https://${SHARED}`] });
  });

  it("is not found while PASSKEY_RP_ID is unset", async () => {
    vi.stubEnv("APP_URL", `https://${OWN}`);
    expect((await ask()).status).toBe(404);
  });

  it("is left out of the proxy, so it never asks for a session", async () => {
    const { config } = await import("@/proxy");
    const guarded = new RegExp(`^${config.matcher[0]}$`);
    expect(guarded.test("/.well-known/webauthn")).toBe(false);
    expect(guarded.test("/.well-known/webauthn-x")).toBe(true);
    expect(guarded.test("/encrypted")).toBe(true);
  });
});
