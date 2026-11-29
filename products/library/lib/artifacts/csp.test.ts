import { describe, expect, it } from "vitest";
import { allowAttribute, frameCsp, frameFolder, frameGuardPolicy, frameHeaders, frameSrc, sandboxAttribute, scriptNoncePolicy } from "./csp";

const origins = { app: "https://library.example.com", rooms: "https://rooms.example.com" };

describe("the frame's headers (design §10)", () => {
  it("deny every network channel, with scripts on", () => {
    expect(frameCsp(origins, "app", "scripts")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src data: blob: https://library.example.com/_m/; font-src data:; media-src https://library.example.com/_m/ blob:; " +
        "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; " +
        "frame-ancestors https://library.example.com https://rooms.example.com; sandbox allow-scripts allow-forms",
    );
  });

  it("hold a second policy beside the first with scripts on, which admits a script element only with the answer's nonce", () => {
    const h = frameHeaders(origins, "app", "scripts", "N0nce_-")["content-security-policy"];
    expect(h).toBe(`${frameCsp(origins, "app", "scripts")}, script-src-elem 'nonce-N0nce_-'`);
    expect(scriptNoncePolicy("N0nce_-")).toBe("script-src-elem 'nonce-N0nce_-'");
    // The first stays whole, and neither says 'strict-dynamic', which would let a page load script from anywhere.
    expect(h).not.toContain("strict-dynamic");
    expect(h.split(", ")).toHaveLength(2);
    // With scripts off there is one policy and no nonce; with them on, no answer goes out without one.
    expect(frameHeaders(origins, "app", "static", null)["content-security-policy"]).toBe(frameCsp(origins, "app", "static"));
    expect(() => frameHeaders(origins, "app", "scripts", null)).toThrow(/nonce/);
  });

  it("take media from the rooms' path for an outsider's frame, and switch scripts off in static mode", () => {
    expect(frameCsp(origins, "rooms", "static")).toBe(
      "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; " +
        "img-src data: blob: https://rooms.example.com/r/_m/; font-src data:; media-src https://rooms.example.com/r/_m/ blob:; " +
        "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; " +
        "frame-ancestors https://library.example.com https://rooms.example.com; sandbox",
    );
    // The iframe's own attribute says what the header says, forms among it: a form runs its handlers and goes nowhere.
    expect(sandboxAttribute("scripts")).toBe("allow-scripts allow-forms");
    expect(frameCsp(origins, "app", "scripts")).toContain("form-action 'none'");
    expect(sandboxAttribute("static")).toBe("");
    expect(allowAttribute).toBe("fullscreen *");
  });

  it("name one ancestor when the rooms have no origin of their own", () => {
    const one = { app: "https://library.example.com", rooms: "https://library.example.com" };
    expect(frameCsp(one, "rooms", "scripts")).toContain("frame-ancestors https://library.example.com; ");
    expect(frameGuardPolicy(one)).toBe("frame-src https://library.example.com/_f/ https://library.example.com/r/_f/");
  });

  it("are exactly these", () => {
    const h = frameHeaders(origins, "app", "scripts", "n");
    expect(Object.keys(h).sort()).toEqual(["cache-control", "content-security-policy", "content-type", "permissions-policy", "referrer-policy", "x-content-type-options", "x-dns-prefetch-control"]);
    expect(h["content-type"]).toBe("text/html; charset=utf-8");
    expect(h["x-dns-prefetch-control"]).toBe("off");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["cache-control"]).toBe("no-store");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["permissions-policy"]).toMatch(/^accelerometer=\(\), /);
    for (const f of ["camera", "microphone", "geolocation", "payment", "usb", "display-capture", "clipboard-read", "picture-in-picture"]) expect(h["permissions-policy"]).toContain(`${f}=()`);
    // Full screen alone is granted, to the frame itself (a film's own button); every other feature is denied.
    expect(h["permissions-policy"]).toMatch(/, fullscreen=\(self\)$/);
    expect(h["permissions-policy"].replace(/, fullscreen=\(self\)$/, "")).not.toMatch(/=\((?!\))/);
  });

  it("let pictures and media, and nothing else, come from the frame's own folder, where it is served from one", () => {
    const folder = frameFolder(origins, "app", "TOKEN");
    expect(folder).toBe("https://library.example.com/_f/TOKEN/");
    expect(frameSrc(origins, "app", "TOKEN")).toBe("https://library.example.com/_f/TOKEN/index.html");
    expect(frameSrc(origins, "rooms", "TOKEN")).toBe("https://rooms.example.com/r/_f/TOKEN/index.html");
    expect(frameCsp(origins, "app", "scripts", folder)).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src data: blob: https://library.example.com/_m/ https://library.example.com/_f/TOKEN/; font-src data:; media-src https://library.example.com/_m/ https://library.example.com/_f/TOKEN/ blob:; " +
        "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; " +
        "frame-ancestors https://library.example.com https://rooms.example.com; sandbox allow-scripts allow-forms",
    );
    expect(frameHeaders(origins, "app", "scripts", "n", folder)["content-security-policy"]).toBe(`${frameCsp(origins, "app", "scripts", folder)}, script-src-elem 'nonce-n'`);
    // With none, the policy is what it was.
    expect(frameCsp(origins, "app", "scripts", null)).toBe(frameCsp(origins, "app", "scripts"));
  });

  it("guard the page around it to the frame paths alone", () => {
    expect(frameGuardPolicy(origins)).toBe("frame-src https://library.example.com/_f/ https://rooms.example.com/r/_f/");
  });
});
