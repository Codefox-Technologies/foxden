import { beforeEach, describe, expect, it, vi } from "vitest";

const validateCliToken = vi.fn();
const peekInstallCode = vi.fn();
const redeemInstallCode = vi.fn();
const assetStream = vi.fn();
const writeAudit = vi.fn(async (_row: unknown) => {});

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/audit/service", () => ({
  writeAudit: (_db: unknown, row: unknown) => writeAudit(row),
}));
vi.mock("@/modules/device/service", () => ({
  validateCliToken: (_db: unknown, token: string) => validateCliToken(token),
}));
vi.mock("@/modules/cli-artifacts/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/cli-artifacts/service")>()),
  peekInstallCode: (_db: unknown, code: string) => peekInstallCode(code),
  redeemInstallCode: (_db: unknown, code: string, ip: string | null) => redeemInstallCode(code, ip),
  assetStream: (asset: string, tag: string) => assetStream(asset, tag),
}));

const { GET } = await import("./route");
const { ReleaseUnavailable } = await import("@/modules/cli-artifacts/service");

function get(headers: Record<string, string> = {}, asset = "foxden-linux-x64"): Promise<Response> {
  return GET(new Request(`https://admin.example.com/api/cli/download/${asset}`, { headers }), {
    params: Promise.resolve({ asset }),
  });
}

function stream() {
  const cancel = vi.fn(async () => {});
  const body = { cancel } as unknown as ReadableStream<Uint8Array>;
  return { body, cancel, size: "3", tag: "foxden-v0.2.0" };
}

const LIVE = { id: "ins_1", orgId: "org_acme" };

beforeEach(() => {
  validateCliToken.mockReset();
  peekInstallCode.mockReset();
  redeemInstallCode.mockReset();
  assetStream.mockReset();
  writeAudit.mockClear();
});

/**
 * An install code is worth eight downloads by default and a cosign install
 * spends five of them, so every use charged for bytes that never arrived is
 * a use the second machine on that code does not get — and the last thing it
 * fails to fetch is the signature. The route therefore spends a use only once
 * the stream has started, never on a 503.
 */
describe("GET /api/cli/download/:asset with an install code", () => {
  it("does not spend a use when the release is unavailable", async () => {
    peekInstallCode.mockResolvedValue(LIVE);
    assetStream.mockRejectedValue(new ReleaseUnavailable("GitHub answered 502 listing releases"));

    const res = await get({ "x-foxden-install-code": "code" });

    expect(res.status).toBe(503);
    expect(peekInstallCode).toHaveBeenCalledWith("code");
    expect(redeemInstallCode).not.toHaveBeenCalled();
  });

  it("spends exactly one use, after the stream has started", async () => {
    peekInstallCode.mockResolvedValue(LIVE);
    const s = stream();
    assetStream.mockResolvedValue(s);
    redeemInstallCode.mockResolvedValue(LIVE);

    const res = await get({ "x-foxden-install-code": "code", "x-real-ip": "203.0.113.9" });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-foxden-tag")).toBe("foxden-v0.2.0");
    expect(redeemInstallCode).toHaveBeenCalledTimes(1);
    expect(redeemInstallCode).toHaveBeenCalledWith("code", "203.0.113.9");
    expect(assetStream.mock.invocationCallOrder[0]).toBeLessThan(redeemInstallCode.mock.invocationCallOrder[0]!);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "cli_artifact.downloaded",
        after: expect.objectContaining({ via: "install-code", orgId: "org_acme", installCodeId: "ins_1" }),
      }),
    );
  });

  it("401s a spent, expired or revoked code before touching GitHub", async () => {
    peekInstallCode.mockResolvedValue(null);

    const res = await get({ "x-foxden-install-code": "code" });

    expect(res.status).toBe(401);
    expect(assetStream).not.toHaveBeenCalled();
    expect(redeemInstallCode).not.toHaveBeenCalled();
  });

  it("401s and drops the stream when the last use went to a concurrent caller", async () => {
    peekInstallCode.mockResolvedValue(LIVE);
    const s = stream();
    assetStream.mockResolvedValue(s);
    redeemInstallCode.mockResolvedValue(null);

    const res = await get({ "x-foxden-install-code": "code" });

    expect(res.status).toBe(401);
    expect(s.cancel).toHaveBeenCalled();
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "cli_artifact.refused" }),
    );
    expect(writeAudit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "cli_artifact.downloaded" }),
    );
  });
});

describe("GET /api/cli/download/:asset with a CLI token", () => {
  it("never consults or spends an install code", async () => {
    validateCliToken.mockResolvedValue({ identityId: "idn_1", email: "ty@codefox.ai", name: "Ty", orgId: "org_codefox" });
    assetStream.mockResolvedValue(stream());

    const res = await get({ authorization: "Bearer tok", "x-foxden-install-code": "code" });

    expect(res.status).toBe(200);
    expect(peekInstallCode).not.toHaveBeenCalled();
    expect(redeemInstallCode).not.toHaveBeenCalled();
  });

  it("401s an invalid token without falling back to the code header", async () => {
    validateCliToken.mockResolvedValue(null);

    expect((await get({ authorization: "Bearer tok", "x-foxden-install-code": "code" })).status).toBe(401);
    expect(peekInstallCode).not.toHaveBeenCalled();
  });
});
