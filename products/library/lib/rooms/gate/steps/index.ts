/**
 * The kinds a gate step can be (design §11.4), in the order the owner is offered them. Four
 * are built in; `corsac-sign` and `deal-document` read a source
 * outside Library and answer "not connected" while it is not set up. A step of a kind not listed here
 * reads as locked.
 */
import { acceptTerms } from "./accept-terms";
import { answerQuestions } from "./answer-questions";
import { corsacSign } from "./corsac-sign";
import { dealDocument } from "./deal-document";
import { ownerApproval } from "./owner-approval";
import type { GateStepKind } from "./step";
import { verifyEmail } from "./verify-email";

export type { GateStepKind, StepState, SourceAdapter, SourceFact } from "./step";

/** A kind whatever its configuration: the engine hands each kind only what its own `schema` parsed. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyKind = GateStepKind<any, any>;

export const STEPS: readonly AnyKind[] = [acceptTerms, verifyEmail, answerQuestions, ownerApproval, corsacSign, dealDocument];

/** A kind by its name in this registry, or null for one this build does not know. */
export const kindOf = (kinds: readonly AnyKind[], kind: string): AnyKind | null => kinds.find((k) => k.kind === kind) ?? null;
