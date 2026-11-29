/**
 * Typed ceremony errors — the route layer maps these to status codes.
 * InvalidStateError / InvalidFieldError are reused from the document
 * services so a single instanceof works across both layers;
 * OtpLockedError passes through untouched from lib/otp.
 */
export { InvalidStateError } from "@/lib/documents/service";
export { InvalidFieldError } from "@/lib/documents/fields";

/** Unknown token, a still-draft ceremony, or a resource outside the token's scope. */
export class NotFoundError extends Error {}

/** Sequential ordering: it is not this signer's turn yet. */
export class TurnError extends Error {}

/** The e-signature consent has not been accepted in this ceremony. */
export class ConsentRequiredError extends Error {}

/** OTP step-up is required and has not been verified. */
export class OtpRequiredError extends Error {}

/** Invalid action input (missing value, bad format, oversized signature). */
export class ValidationError extends Error {}
