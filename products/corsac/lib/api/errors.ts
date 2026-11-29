import { ValidationError } from "@/lib/ceremony/errors";
import { InvalidFieldError } from "@/lib/documents/fields";
import { InvalidPdfError, InvalidStateError } from "@/lib/documents/service";
import { SsrfError } from "@/lib/webhooks/service";
import { problem } from "@codefox/shared/http/problems";

/**
 * Service error → problem+json mapping shared by every /api/v1 route.
 * State conflicts (the "Document is …" family) are 409; other invalid-state
 * and validation failures are 422; unknown errors rethrow — the resulting
 * 500 is honest about a bug instead of dressing it as a client error.
 */
export function apiError(e: unknown): Response {
  if (e instanceof InvalidPdfError) return problem(422, "Invalid PDF", e.message);
  if (e instanceof InvalidStateError) {
    if (/^(document|recipient|field) not found: /.test(e.message))
      return problem(404, "Not found", e.message);
    const conflict =
      e.message.startsWith("Document is ") ||
      e.message.startsWith("This recipient has viewed") || // §5: void and reissue
      e.message === "only draft documents can be deleted";
    return conflict
      ? problem(409, "Conflict", e.message)
      : problem(422, "Invalid state", e.message);
  }
  if (e instanceof InvalidFieldError) return problem(422, "Validation failed", e.message);
  if (e instanceof ValidationError) return problem(422, "Validation failed", e.message);
  if (e instanceof SsrfError) return problem(422, "Validation failed", e.message);
  throw e;
}
