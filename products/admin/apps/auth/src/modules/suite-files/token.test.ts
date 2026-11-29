import { beforeAll, describe, expect, it } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import { TRANSFER_TOKEN_TTL_MS } from "@/suite-mcp/files";
import { mintTransferToken, parseTransferToken, verifyTransferToken } from "./token";

/**
 * The gateway's file transfer tokens (`token.ts`). Single use is the database's
 * (`redeemTransferToken`, the integration suite); what is proved here is that a
 * token is bound to one direction, one file, one owner and fifteen minutes, and
 * that nothing a holder can change in it survives verification.
 */

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://auth:auth@localhost:5432/codefox_auth";
  process.env.APP_SECRET = "test-secret-at-least-32-characters-long";
  process.env.HOME_ORG_ID = "org_codefox";
  resetEnvCacheForTests();
});

const NOW = 1_800_000_000_000;
const FILE = "fil_abc123";
const OWNER = "idn_mo";

describe("transfer tokens", () => {
  it("verifies for its own direction, file and owner, and says when it lapses", () => {
    const { token, expiresAt } = mintTransferToken("download", FILE, OWNER, NOW);
    expect(expiresAt.getTime()).toBe(NOW + TRANSFER_TOKEN_TTL_MS);
    expect(verifyTransferToken(token, "download", OWNER, NOW)).toMatchObject({ fileId: FILE, expiresMs: NOW + TRANSFER_TOKEN_TTL_MS });
  });

  it("refuses an expired token (15 minutes and a millisecond later)", () => {
    const { token } = mintTransferToken("download", FILE, OWNER, NOW);
    expect(verifyTransferToken(token, "download", OWNER, NOW + TRANSFER_TOKEN_TTL_MS)).toBeNull();
    expect(verifyTransferToken(token, "download", OWNER, NOW + TRANSFER_TOKEN_TTL_MS + 1)).toBeNull();
  });

  it("refuses an upload token presented as a download, and the reverse", () => {
    const up = mintTransferToken("upload", FILE, OWNER, NOW).token;
    expect(verifyTransferToken(up, "download", OWNER, NOW)).toBeNull();
    const down = mintTransferToken("download", FILE, OWNER, NOW).token;
    expect(verifyTransferToken(down, "upload", OWNER, NOW)).toBeNull();
  });

  it("refuses another person's file: a token is bound to the owner it was signed for", () => {
    const { token } = mintTransferToken("download", FILE, OWNER, NOW);
    expect(verifyTransferToken(token, "download", "idn_eve", NOW)).toBeNull();
  });

  it("refuses a token whose file id was swapped for another file's", () => {
    const { token } = mintTransferToken("download", FILE, OWNER, NOW);
    const swapped = token.replace(FILE, "fil_other9");
    expect(parseTransferToken(swapped)?.fileId).toBe("fil_other9");
    expect(verifyTransferToken(swapped, "download", OWNER, NOW)).toBeNull();
  });

  it("refuses a token whose expiry was pushed later", () => {
    const { token } = mintTransferToken("download", FILE, OWNER, NOW);
    const later = token.replace(`.${NOW + TRANSFER_TOKEN_TTL_MS}.`, `.${NOW + 10 * TRANSFER_TOKEN_TTL_MS}.`);
    expect(verifyTransferToken(later, "download", OWNER, NOW)).toBeNull();
  });

  it("refuses a forged signature and anything not shaped like a token, without throwing", () => {
    const { token } = mintTransferToken("download", FILE, OWNER, NOW);
    const forged = `${token.slice(0, -43)}${"A".repeat(43)}`;
    expect(verifyTransferToken(forged, "download", OWNER, NOW)).toBeNull();
    for (const junk of ["", "fil_x", "../../etc/passwd", `${token}.extra`, token.slice(0, -1)]) {
      expect(verifyTransferToken(junk, "download", OWNER, NOW)).toBeNull();
    }
  });

  it("gives every token its own jti, so each is redeemed on its own", () => {
    const a = parseTransferToken(mintTransferToken("download", FILE, OWNER, NOW).token);
    const b = parseTransferToken(mintTransferToken("download", FILE, OWNER, NOW).token);
    expect(a?.jti).not.toBe(b?.jti);
  });
});
