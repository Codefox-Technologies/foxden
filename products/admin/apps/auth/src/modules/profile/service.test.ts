import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.test" }) }));

const { PHOTO_MAX_BYTES, ProfileRefused, checkPhoto, fetchGooglePicture, isGooglePictureUrl, largerGooglePicture, photoUrl } = await import("./service");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("checkPhoto", () => {
  it("takes PNG, JPEG and WebP by their own first bytes", () => {
    expect(checkPhoto(PNG)).toBe("image/png");
    expect(checkPhoto(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(checkPhoto(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
  });

  it("attack: an HTML or SVG file named photo.png is refused, since the route serves it to every product", () => {
    expect(() => checkPhoto(new TextEncoder().encode("<svg onload=alert(1)>"))).toThrow(ProfileRefused);
    expect(() => checkPhoto(new TextEncoder().encode("<html><script>"))).toThrow(ProfileRefused);
  });

  it("refuses an empty file and one over 256 KB", () => {
    expect(() => checkPhoto(new Uint8Array())).toThrow(/Choose an image/);
    const big = new Uint8Array(PHOTO_MAX_BYTES + 1);
    big.set(PNG);
    expect(() => checkPhoto(big)).toThrow(/256 KB/);
  });
});

describe("Google pictures", () => {
  it("knows Google's picture hosts and nothing else", () => {
    expect(isGooglePictureUrl("https://lh3.googleusercontent.com/a/abc=s96-c")).toBe(true);
    expect(isGooglePictureUrl("http://lh3.googleusercontent.com/a/abc")).toBe(false);
    expect(isGooglePictureUrl("https://googleusercontent.com.evil.example/a")).toBe(false);
    expect(isGooglePictureUrl("https://evilgoogleusercontent.com/a")).toBe(false);
    expect(isGooglePictureUrl("https://user:pw@lh3.googleusercontent.com/a")).toBe(false);
  });

  it("asks for the 512 pixel picture instead of the 96 a sign-in names", () => {
    expect(largerGooglePicture("https://lh3.googleusercontent.com/a/abc=s96-c")).toBe("https://lh3.googleusercontent.com/a/abc=s512-c");
    expect(largerGooglePicture("https://lh3.googleusercontent.com/a/abc")).toBe("https://lh3.googleusercontent.com/a/abc");
  });

  it("attack: a picture address on another host (an internal one, say) is never fetched", async () => {
    const fetchImpl = vi.fn();
    await expect(fetchGooglePicture("https://169.254.169.254/latest/meta-data", fetchImpl as unknown as typeof fetch)).rejects.toThrow(ProfileRefused);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never follows a redirect, and refuses what is not an image", async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("error");
      return new Response("<html>", { status: 200 });
    });
    await expect(fetchGooglePicture("https://lh3.googleusercontent.com/a/x=s96-c", fetchImpl as unknown as typeof fetch)).rejects.toThrow(/PNG, JPEG or WebP/);
  });

  it("refuses a picture that says it is too large before reading it", async () => {
    const fetchImpl = vi.fn(async () => new Response(PNG, { status: 200, headers: { "content-length": String(PHOTO_MAX_BYTES + 1) } }));
    await expect(fetchGooglePicture("https://lh3.googleusercontent.com/a/x", fetchImpl as unknown as typeof fetch)).rejects.toThrow(/256 KB/);
  });

  it("returns the bytes of a real picture", async () => {
    const fetchImpl = vi.fn(async () => new Response(PNG, { status: 200 }));
    expect(await fetchGooglePicture("https://lh3.googleusercontent.com/a/x", fetchImpl as unknown as typeof fetch)).toEqual(PNG);
  });
});

describe("photoUrl", () => {
  it("is Admin's own route with the key in it", () => {
    expect(photoUrl("k".repeat(43))).toBe(`https://admin.example.test/api/people/photo/${"k".repeat(43)}`);
  });
});
