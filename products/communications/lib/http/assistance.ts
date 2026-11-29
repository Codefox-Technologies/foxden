import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

const id = z.string().uuid();

export const aiPolicyPathSchema = z.object({ id }).strict();
export const aiPolicyInputSchema = z.object({
  mode: z.enum(["off", "draft", "auto"]),
  expectedRevision: z.number().int().nonnegative(),
  agentName: z.string().min(1).max(60).optional(),
  handoffMessage: z.string().min(1).max(500).optional(),
  autoDailyLimit: z.number().int().min(1).max(200).optional(),
  autoConversationGuard: z.number().int().min(1).max(50).optional(),
  socialReply: z.boolean().optional(),
  socialLine: z.string().trim().min(1).max(300).optional(),
  clarifyOnce: z.boolean().optional(),
  answerAfterHandoff: z.boolean().optional(),
  stillWaitingLine: z.string().trim().min(1).max(300).optional(),
  closerLine: z.string().trim().max(120).optional(),
  conversational: z.boolean().optional(),
  acknowledged: z.boolean().optional(),
}).strict();

export const aiRunsListInputSchema = z.object({ id }).strict();
export const aiRunGetInputSchema = z.object({ id }).strict();
export const aiRunRequestInputSchema = z.object({
  kind: z.enum(["reply", "summary"]),
  requestId: z.string().uuid(),
  expectedVersion: z.number().int().nonnegative(),
}).strict();

// The MCP forms: the HTTP body plus the inbox or conversation `id` that travels in the path over HTTP.
export const aiPolicyToolInputSchema = aiPolicyInputSchema.extend({ id });
export const aiRunRequestToolInputSchema = aiRunRequestInputSchema.extend({ id });

export function parseAiPolicyInput(value: unknown): z.infer<typeof aiPolicyInputSchema> {
  const result = aiPolicyInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_ai_policy", 400, "Choose off, draft or auto, an auto daily limit from 1 to 200, and conversation-policy fields within their limits: social and still-waiting lines of 1 to 300 characters, a closer line of up to 120, and boolean switches.");
  return result.data;
}

export function parseAiRunRequestInput(value: unknown): z.infer<typeof aiRunRequestInputSchema> {
  const result = aiRunRequestInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_ai_request", 400, "Supply a kind, request ID and conversation version.");
  return result.data;
}
