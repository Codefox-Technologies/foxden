import { z } from "zod/v3";
import { completeJson, type LlmClient } from "@codefox/shared/ai";
import { llmClient } from "@/lib/ai/client";

/**
 * A suggested subject and message for a signing invitation.
 *
 * **What the model is allowed to see is the whole design of this module.** It
 * gets the document's title, who is being asked to sign, whether they sign at
 * once or in turn, and a deadline if one is set. It never gets the PDF, or a
 * page of it, or a line of it. Those are somebody's NDA, and a two-line
 * covering email does not need them to be written well — the title and the
 * signer names carry every fact the sentence actually uses.
 *
 * That bound is not a setting. There is no flag here that widens it, because
 * a flag is how it would eventually get widened.
 */
export interface InviteSuggestion {
  subject: string;
  message: string;
}

/** Validated at the call site, per the `completeJson` contract: the reply is
 *  a model's, and it lands in a field a counterparty will read. */
const suggestionSchema = z.object({
  subject: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(600),
});

export interface InviteContext {
  /** The sending organisation's name, passed in rather than read from the
   *  environment so this module has no ambient dependency at all — the only
   *  things it knows are the ones on this interface. */
  orgName: string;
  title: string;
  /** Signer display names, in signing order. */
  signers: string[];
  ordering: "parallel" | "sequential";
  expiresAt: Date | null;
}

const SYSTEM = [
  "You write the covering email that asks somebody to sign a document.",
  "",
  "Return a subject and a message.",
  "",
  "Subject: under 70 characters, names the document, no greeting.",
  "Message: one to three sentences, addressed to the signer. Say what the",
  "document is and what you are asking for. If there is a deadline, say it.",
  "",
  "Write plainly. No marketing language, no 'streamline' or 'seamless', no",
  "exclamation marks, no em dashes. Do not invent facts about the document:",
  "you are told its title and who signs it, and that is all you know. Do not",
  "promise anything about its contents.",
].join("\n");

/**
 * Everything the model is given about the document, in one function so that
 * "what leaves the instance" is a thing you can read in full and a test can
 * assert on, rather than a shape assembled across three call sites.
 */
export function userPrompt(ctx: InviteContext): string {
  const lines = [
    `Sender organisation: ${ctx.orgName}`,
    `Document title: ${ctx.title}`,
    `Signers, in order: ${ctx.signers.join(", ") || "not yet named"}`,
    ctx.ordering === "sequential"
      ? "They sign one after another."
      : "They can all sign at once.",
  ];
  if (ctx.expiresAt) {
    lines.push(`The link stops working on ${ctx.expiresAt.toDateString()}.`);
  }
  return lines.join("\n");
}

/**
 * Ask the gateway for a subject and message. Returns `null` when no gateway
 * is configured — the self-hosted case, and the reason every caller must
 * treat a suggestion as absent rather than awaited.
 */
export async function suggestInvite(
  ctx: InviteContext,
  client: LlmClient = llmClient(),
): Promise<InviteSuggestion | null> {
  if (!client.configured) return null;

  const raw = await completeJson<unknown>(client, {
    system: SYSTEM,
    user: userPrompt(ctx),
    // Two short strings. The cap is a cost bound, not a target.
    maxTokens: 400,
    tier: "fast",
    // Steady rather than inventive: this is a covering email, and a sender
    // who presses the button twice should not get two different voices.
    temperature: 0.3,
    schema: {
      name: "invite_suggestion",
      schema: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Email subject, under 70 characters." },
          message: { type: "string", description: "One to three sentences to the signer." },
        },
        required: ["subject", "message"],
        additionalProperties: false,
      },
    },
  });

  // A model wrote this and it is about to land in a field somebody sends. If
  // it is not the shape asked for, there is no partial credit: the caller
  // shows nothing and the sender keeps what they typed.
  const parsed = suggestionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
