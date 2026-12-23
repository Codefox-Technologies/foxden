import { z } from "zod/v3";
import { completeJson, type LlmClient } from "@codefox/shared/ai";
import { gatewayErrorCode, llmClient } from "@/lib/ai/client";
import { AiDailyLimitError } from "@/lib/ai/usage";

/**
 * Only refines apply.ts's round-robin, never replaces it: a hint it does not confidently resolve, or no
 * gateway, falls back.
 * The model sees each signer's id, name, email and whether they are the sender, and the hints with their
 * labels. Never the PDF.
 */

interface PartyHintInfo {
  /** apply.ts's grouping key, such as "party b" or "col:1:0". */
  hint: string;
  label: string | null;
}

interface SignerInfo {
  id: string;
  name: string;
  email: string;
  /** This signer's email matches the document owner's. */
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
 * Answers an empty map, and never throws except for a spent allowance, when unconfigured, when there is
 * nothing to disambiguate, or when the answer does not check out.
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
      maxTokens: 400,
      tier: "fast",
      // The same document detected twice should route the same way.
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
    // The playground's daily allowance is spent: the person must hear that, so it is not a fallback.
    if (e instanceof AiDailyLimitError) throw e;
    // gateway/network failure — the round-robin already has this
    console.warn(`[ai] party-hint refinement failed: ${gatewayErrorCode(e)}`);
    return out;
  }

  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) return out;

  // A model wrote this: accept only a hint and a signer we gave it.
  const hintSet = new Set(hints.map((h) => h.hint));
  const signerIds = new Set(signers.map((s) => s.id));
  for (const a of parsed.data.assignments) {
    if (hintSet.has(a.hint) && signerIds.has(a.recipientId) && !out.has(a.hint)) {
      out.set(a.hint, a.recipientId);
    }
  }
  return out;
}
