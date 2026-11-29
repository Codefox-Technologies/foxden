/**
 * The document services' two refusal types, in a leaf module of their own so
 * that a module the services import (`lib/playground.ts`) can extend them
 * without an import cycle. `service.ts` re-exports both, so every existing
 * `import { InvalidStateError } from "@/lib/documents/service"` is the same
 * class and every `instanceof` keeps working.
 */
export class InvalidPdfError extends Error {}
export class InvalidStateError extends Error {}
