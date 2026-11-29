import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/errors";

const { putObject } = vi.hoisted(() => ({ putObject: vi.fn(async (_key: string, _bytes: Buffer) => undefined) }));
vi.mock("@/lib/storage", () => ({ putObject }));

const { storeAttachment, ATTACHMENT_MAX_BYTES } = await import("@/lib/domain/attachments");

function base64Of(bytes: number[]): string {
  return Buffer.from(bytes).toString("base64");
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0];
const RIFF_NOT_WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]; // RIFF...AVI, not WEBP
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

describe("storeAttachment", () => {
  it("rejects a payload that is not valid base64 content", async () => {
    await expect(storeAttachment({ contentType: "image/png", contentBase64: "not base64 at all!!" })).rejects.toBeInstanceOf(AppError);
  });

  it("rejects bytes over the size cap", async () => {
    const oversized = Buffer.concat([Buffer.from(PNG_MAGIC), Buffer.alloc(ATTACHMENT_MAX_BYTES)]);
    await expect(
      storeAttachment({ contentType: "image/png", contentBase64: oversized.toString("base64") }),
    ).rejects.toMatchObject({ code: "attachment_too_large" });
  });

  it("rejects content whose bytes don't match any known image format", async () => {
    await expect(
      storeAttachment({ contentType: "image/png", contentBase64: base64Of([...Buffer.from("hello world")]) }),
    ).rejects.toMatchObject({ code: "attachment_invalid" });
  });

  it("rejects a RIFF payload that isn't actually WEBP", async () => {
    await expect(
      storeAttachment({ contentType: "image/webp", contentBase64: base64Of(RIFF_NOT_WEBP) }),
    ).rejects.toMatchObject({ code: "attachment_invalid" });
  });

  it("accepts a real PNG, stores it and returns its pointer", async () => {
    putObject.mockClear();
    const result = await storeAttachment({ contentType: "image/png", contentBase64: base64Of(PNG_MAGIC) });
    expect(putObject).toHaveBeenCalledTimes(1);
    const [key, bytes] = putObject.mock.calls[0]!;
    expect(key).toBe(`message-attachments/${result.id}`);
    expect(Buffer.isBuffer(bytes)).toBe(true);
    expect(result).toEqual({ id: result.id, contentType: "image/png", byteSize: PNG_MAGIC.length, storageKey: `message-attachments/${result.id}` });
  });

  it("accepts a real JPEG and a real WEBP", async () => {
    await expect(storeAttachment({ contentType: "image/jpeg", contentBase64: base64Of(JPEG_MAGIC) })).resolves.toMatchObject({ contentType: "image/jpeg" });
    await expect(storeAttachment({ contentType: "image/webp", contentBase64: base64Of(WEBP) })).resolves.toMatchObject({ contentType: "image/webp" });
  });
});
