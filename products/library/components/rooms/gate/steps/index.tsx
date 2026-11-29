"use client";

import type { ComponentType } from "react";
import { AcceptTermsFields } from "./accept-terms";
import { AnswerQuestionsFields } from "./answer-questions";
import type { StepFieldsProps } from "./common";
import { CorsacSignFields } from "./corsac-sign";
import { DealDocumentFields } from "./deal-document";
import { OwnerApprovalFields } from "./owner-approval";
import { VerifyEmailFields } from "./verify-email";

export type { StepFieldsProps } from "./common";

/** One configuration component per kind of step (lib/rooms/gate/steps); a kind with none offers its wording alone. */
export const STEP_FIELDS: Record<string, ComponentType<StepFieldsProps>> = {
  "accept-terms": AcceptTermsFields,
  "verify-email": VerifyEmailFields,
  "answer-questions": AnswerQuestionsFields,
  "owner-approval": OwnerApprovalFields,
  "corsac-sign": CorsacSignFields,
  "deal-document": DealDocumentFields,
};
