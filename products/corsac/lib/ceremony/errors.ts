/**
 * InvalidStateError and InvalidFieldError are the document services' own, so one instanceof works across both
 * layers.
 */
export { InvalidStateError } from "@/lib/documents/service";
export { InvalidFieldError } from "@/lib/documents/fields";

/** Also a still-draft ceremony, or a resource outside the token's scope. */
export class NotFoundError extends Error {}

export class TurnError extends Error {}

export class ConsentRequiredError extends Error {}

export class OtpRequiredError extends Error {}

export class ValidationError extends Error {}
