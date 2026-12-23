/**
 * A module of its own, so `lib/playground.ts`, which the services import, can extend these without an import
 * cycle.
 */
export class InvalidPdfError extends Error {}
export class InvalidStateError extends Error {}
