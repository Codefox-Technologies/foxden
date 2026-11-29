import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INSTALLER_DEFAULT_ORIGIN, installLine } from "./install-line";

const installer = readFileSync(fileURLToPath(new URL("../../../public/install.sh", import.meta.url)), "utf8");

describe("the install line the Install codes page prints (F29)", () => {
  it("sends a code made on a customer's Admin to that Admin, never to Codefox's", () => {
    const line = installLine("https://admin.acme.example");
    expect(line).toBe('FOXDEN_ORIGIN=https://admin.acme.example FOXDEN_INSTALL_CODE=… bash -c "$(curl -fsSL https://admin.acme.example/cli)"');
    expect(line).not.toContain("codefox.ai");
  });

  it("keeps the short line on Codefox's own Admin, where the installer's fallback is already right", () => {
    expect(installLine("https://admin.codefox.ai/")).toBe('FOXDEN_INSTALL_CODE=… bash -c "$(curl -fsSL https://admin.codefox.ai/cli)"');
  });

  it("knows the installer's real fallback: the script falls back to it, and reads FOXDEN_ORIGIN first", () => {
    expect(installer).toContain(`DEFAULT_ORIGIN="${INSTALLER_DEFAULT_ORIGIN}"`);
    expect(installer).toContain('ORIGIN="${FOXDEN_ORIGIN:-}"');
    expect(installer).toContain('INSTALL_CODE="${FOXDEN_INSTALL_CODE:-}"');
  });
});
