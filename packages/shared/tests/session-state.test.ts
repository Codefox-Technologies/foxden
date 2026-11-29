import { describe, expect, it } from "vitest";
import { adminHome } from "../src/access/directory.ts";
import { sessionStateResponse } from "../src/auth/session-state.ts";

describe("sessionStateResponse", () => {
  it("answers 200 while signed in and 401 with the signed-out page once not", async () => {
    const ok = sessionStateResponse(true);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const gone = sessionStateResponse(false);
    expect(gone.status).toBe(401);
    expect(await gone.json()).toEqual({ signedIn: false, signIn: "/login?signed_out=1" });
    expect(await sessionStateResponse(false, "/signin").json()).toMatchObject({ signIn: "/signin?signed_out=1" });
  });
});

describe("adminHome", () => {
  it("is Admin's home while connected and null while alone", () => {
    expect(adminHome({ CODEFOX_AUTH_ISSUER: "https://admin.example.com" })).toBe("https://admin.example.com/");
    expect(adminHome({ CODEFOX_AUTH_ISSUER: "https://admin.example.com", CODEFOX_AUTH_ORIGIN: "https://console.example.com/" })).toBe("https://console.example.com/");
    expect(adminHome({})).toBeNull();
  });
});
