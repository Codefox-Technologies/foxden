import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { MAX_UPLOAD_BYTES } from "./service";

/**
 * The upload form posts the PDF through a server action. Next's body parser
 * defaults to 1 MB, so a config that does not raise it silently caps uploads
 * far below the 25 MB the form, /api/verify and the service all promise —
 * and the user sees Next's error page instead of our message. Shipped once.
 */
describe("server action body limit", () => {
  it("leaves room for a MAX_UPLOAD_BYTES PDF plus multipart overhead", () => {
    const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    expect(typeof limit).toBe("string");
    const mb = Number(String(limit).replace(/mb$/i, ""));
    expect(mb * 1024 * 1024).toBeGreaterThan(MAX_UPLOAD_BYTES);
  });
});
