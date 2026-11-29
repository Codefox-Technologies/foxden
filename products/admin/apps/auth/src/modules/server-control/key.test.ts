import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { CONTROL_SOCKET, controlConfig, controlKeyFrom } = await import("./client");

/** What `printf '%s\nfoxden-control-v1' "$APP_SECRET" | sha256sum` gives for this secret, run once in a shell. */
const SECRET = "admin-dashboard-local-test-secret-0123456789";
const VECTOR = "a8508044c854aaf4535a1ca459607d57da69b7e6da2c60a120ce4e8508edfc4f";

describe("the control key", () => {
  it("is the sum the service's container makes from the same secret", () => {
    expect(controlKeyFrom(SECRET)).toBe(VECTOR);
    // The entrypoint's own line, so a change to either side shows up here.
    const entrypoint = readFileSync(join(process.cwd(), "../../../../tools/foxden/control/entrypoint.sh"), "utf8");
    expect(entrypoint).toContain(`printf '%s\\nfoxden-control-v1' "$APP_SECRET" | sha256sum | cut -d' ' -f1`);
  });

  it("is on wherever the service's socket is, with nothing to set", () => {
    expect(controlConfig({ APP_SECRET: SECRET }, () => true)).toEqual({ socket: CONTROL_SOCKET, key: VECTOR });
    expect(controlConfig({ APP_SECRET: SECRET }, () => false)).toBeNull();
    expect(controlConfig({}, () => true)).toBeNull();
  });

  it("keeps a socket and key an operator set by hand", () => {
    expect(controlConfig({ APP_SECRET: SECRET, FOXDEN_CONTROL_SOCKET: "/tmp/x.sock", FOXDEN_CONTROL_KEY: "ab".repeat(32) }, () => true)).toEqual({ socket: "/tmp/x.sock", key: "ab".repeat(32) });
  });
});
