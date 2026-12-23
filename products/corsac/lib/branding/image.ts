import { checkLogo } from "@codefox/shared/files/logo.ts";

/**
 * Decided by the file's own bytes, never its name or the browser's claimed type. SVG is refused on purpose: it
 * can carry script and external references, and the logo is served from the app's own origin. Nothing is
 * re-encoded, so the bytes stored are the bytes validated.
 */

export const LOGO_MAX_BYTES = 512 * 1024;
const LOGO_MAX_SIDE = 2000;
const LOGO_MIN_SIDE = 16;

type LogoType = "image/png" | "image/jpeg";

export class InvalidLogoError extends Error {}

interface ValidLogo {
  type: LogoType;
  ext: "png" | "jpg";
  width: number;
  height: number;
  sha256: string;
}

export function validateLogo(bytes: Buffer): ValidLogo {
  const checked = checkLogo(bytes, { types: ["image/png", "image/jpeg"], maxBytes: LOGO_MAX_BYTES, minSide: LOGO_MIN_SIDE, maxSide: LOGO_MAX_SIDE });
  if (!checked.ok) {
    switch (checked.reason) {
      case "empty":
        throw new InvalidLogoError("The logo file is empty");
      case "too_large":
        throw new InvalidLogoError(`The logo is ${Math.ceil(bytes.length / 1024)} KB; the limit is ${LOGO_MAX_BYTES / 1024} KB`);
      case "type":
        throw new InvalidLogoError("The logo must be a PNG or JPEG image (SVG is not accepted)");
      case "unreadable":
        throw new InvalidLogoError("The logo image is damaged or unreadable");
      case "too_small":
        throw new InvalidLogoError(`The logo must be at least ${LOGO_MIN_SIDE} px on each side`);
      case "too_big":
        throw new InvalidLogoError(`The logo must be at most ${LOGO_MAX_SIDE} px on each side`);
    }
  }
  const type = checked.type as LogoType;
  return { type, ext: type === "image/png" ? "png" : "jpg", width: checked.width!, height: checked.height!, sha256: checked.sha256 };
}
