import { config } from "@/lib/config";
import { AppError } from "@/lib/errors";

// Deliberately not `@codefox/shared/auth/same-origin`: even its "fetch-metadata" policy admits a missing or "null"
// Origin on `Sec-Fetch-Site: same-origin|none`, and compares parsed origins (so "https://host/" passes). Every
// mutation here is a fetch from this app's own pages, which always sends an exact Origin, so this stays stricter.
export function requireSameOrigin(request: Request): void {
  const supplied = request.headers.get("origin");
  try {
    if (!supplied) throw new Error("missing origin");
    const parsed = new URL(supplied);
    if (supplied !== parsed.origin || parsed.origin !== new URL(config().BASE_URL).origin) {
      throw new Error("origin mismatch");
    }
  } catch {
    throw new AppError("request.invalid_origin", 403, "Request origin is not allowed.");
  }
}
