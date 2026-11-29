import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.test/" }) }));
vi.mock("@/db/client", () => ({ db: {} }));

import { brandForProfile, logoUrl, sniffLogoType } from "./service";

const bytes = (...head: number[]) => new Uint8Array([...head, ...new Array(16).fill(0)]);
const text = (value: string) => new TextEncoder().encode(value);

describe("sniffLogoType", () => {
  it("knows a PNG, a JPEG and a WebP by their first bytes", () => {
    expect(sniffLogoType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(sniffLogoType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffLogoType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50, 0, 0]))).toBe("image/webp");
  });

  it("refuses an SVG (attack: script in an image every product draws)", () => {
    expect(sniffLogoType(text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'))).toBeNull();
    expect(sniffLogoType(text('<?xml version="1.0"?><svg/>'))).toBeNull();
  });

  it("refuses a page or a script whatever it was named (attack: logo.png that is HTML)", () => {
    expect(sniffLogoType(text("<!doctype html><script>alert(1)</script>"))).toBeNull();
    expect(sniffLogoType(text("GIF89a"))).toBeNull();
    expect(sniffLogoType(new Uint8Array())).toBeNull();
    // A RIFF file that is not WebP (a WAV, an AVI).
    expect(sniffLogoType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45]))).toBeNull();
  });
});

describe("the brand as the profile carries it", () => {
  const sha = "0123456789abcdef".repeat(4);

  it("is null when nothing is set, so a product keeps its own look", () => {
    expect(brandForProfile({ accent: null, paper: null, supportEmail: null, logo: null })).toBeNull();
  });

  it("names the logo by Admin's own public address, with the image's hash in it", () => {
    expect(logoUrl(sha)).toBe("https://admin.example.test/api/brand/logo?v=0123456789abcdef");
    expect(brandForProfile({ accent: "#1f6feb", paper: "A4", supportEmail: null, logo: { type: "image/png", sha256: sha } })).toEqual({
      accent: "#1f6feb",
      paper: "A4",
      supportEmail: null,
      logoUrl: "https://admin.example.test/api/brand/logo?v=0123456789abcdef",
    });
  });
});
