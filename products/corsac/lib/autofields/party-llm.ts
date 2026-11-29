import { z } from "zod/v3";
import { completeJson, type LlmClient } from "@codefox/shared/ai";
import { gatewayErrorCode, llmClient } from "@/lib/ai/client";
import { AiDailyLimitError } from "@/lib/ai/usage";

/**
 * Optional LLM assist for apply.ts's mechanical partyHint round-robin.
 *
 * The round-robin (apply.ts) is the reliable backbone and runs unconditionally;
 * this module only gets to REFINE its answer, never replace it — every hint
 * it doesn't confidently resolve, and every hint when no gateway is
 * configured, falls straight back to the round-robin. Unconfigured is the
 * normal case (see lib/ai/client.ts), not a failure to handle specially.
 *
 * What the model sees, in full: each signer's id, name, email, and whether
 * they are the document's SENDER — never the PDF, never a line of it. That
 * is enough to encode the one thing the mechanical pass can't: the sender
 * drafted this document, so a party asking the signer to supply their own
 * identifying details is normally the OTHER side, not the sender.
 */

export interface PartyHintInfo {
  /** apply.ts's grouping key — "party b", "col:1:0", etc. Opaque to the model. */
  hint: string;
  /** A human-readable label carried by one of the candidates in this group, when any. */
  label: string | null;
}

export interface SignerInfo {
  id: string;
  name: string;
  email: string;
  /** True when this signer's email matches the document owner's. */
  isSender: boolean;
}

const SYSTEM = [
  "A contract's fields were detected automatically and grouped into PARTIES —",
  "distinct sides of the agreement — but which real signer belongs to which",
  "party is not yet decided. Assign each party to exactly one signer.",
  "",
  "The sender drafted and is sending this document for signature. A party",
  "whose fields ask the signer to supply identifying details about",
  "themselves (a name, a company, an address) is normally the OTHER side of",
  "the agreement, not the sender's own information — the sender already",
  "knows their own details and would not need a field prompting for them.",
  "",
  "If a party's label gives no signal either way, or you are unsure, fall",
  "back to the signers in the order given.",
  "",
  "Return one assignment per party listed. Never invent a party or a",
  "signer id that was not given to you.",
].join("\n");

const resultSchema = z.object({
  assignments: z.array(z.object({ hint: z.string(), recipientId: z.string() })),
});

/**
 * Best-effort refinement of the round-robin's party→signer mapping.
 * Returns an empty map — never throws — when unconfigured, when there is
 * nothing to disambiguate (fewer than 2 signers, or no hints), or when the
 * call or the model's answer doesn't check out. Every hint left unmapped is
 * apply.ts's to fill in with the deterministic fallback.
 */
export async function resolvePartyHintsWithLlm(
  hints: PartyHintInfo[],
  signers: SignerInfo[],
  client: LlmClient = llmClient(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!client.configured || hints.length === 0 || signers.length < 2) return out;

  const user = [
    "Signers, in signing order:",
    ...signers.map(
      (s, i) =>
        `${i + 1}. id=${s.id} name=${JSON.stringify(s.name)}${s.isSender ? " (this is the sender)" : ""}`,
    ),
    "",
    "Parties found on the document:",
    ...hints.map((h) => `- hint=${JSON.stringify(h.hint)}${h.label ? ` label=${JSON.stringify(h.label)}` : ""}`),
  ].join("\n");

  let raw: unknown;
  try {
    raw = await completeJson<unknown>(client, {
      system: SYSTEM,
      user,
      // A handful of short id/label pairs — this is a routing decision, not prose.
      maxTokens: 400,
      tier: "fast",
      // Deterministic: the same document redetected twice should route the
      // same way, not flip a coin between its own two prior answers.
      temperature: 0,
      schema: {
        name: "party_assignment",
        schema: {
          type: "object",
          properties: {
            assignments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  hint: { type: "string" },
                  recipientId: { type: "string" },
                },
                required: ["hint", "recipientId"],
                additionalProperties: false,
              },
            },
          },
          required: ["assignments"],
          additionalProperties: false,
        },
      },
    });
  } catch (e) {
    // The playground's daily allowance is spent: that is the person's to hear, not a fallback.
    if (e instanceof AiDailyLimitError) throw e;
    // gateway/network failure — the round-robin already has this
    console.warn(`[ai] party-hint refinement failed: ${gatewayErrorCode(e)}`);
    return out;
  }

  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) return out;

  // A model wrote this. Only accept an assignment naming a hint and a
  // signer we actually gave it — anything else is dropped, not trusted.
  const hintSet = new Set(hints.map((h) => h.hint));
  const signerIds = new Set(signers.map((s) => s.id));
  for (const a of parsed.data.assignments) {
    if (hintSet.has(a.hint) && signerIds.has(a.recipientId) && !out.has(a.hint)) {
      out.set(a.hint, a.recipientId);
    }
  }
  return out;
}
