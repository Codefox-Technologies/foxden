/**
 * The gate's words and limits that screens draw as well as the server checks. Pure, so a
 * client component may import it; the step kinds re-export what they own.
 */

/** What the owner is told wherever terms are set up (founder: the room tells its owner so). */
export const ACCEPTANCE_NOTICE =
  "An acceptance is a record that the person accepted these terms: the version they read, the name they typed, their address and the time. It is not a signature. For a signed document, use a signing step.";

/** What a visitor ticks when a step sets no words of its own. */
export const DEFAULT_STATEMENT = "I have read these terms and I accept them.";

export const QUESTION_TYPES = ["short", "long", "choice"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const QUESTION_TYPE_WORDS: Record<QuestionType, string> = { short: "A line of text", long: "A paragraph", choice: "One of a few answers" };
export const MAX_QUESTIONS = 20;
export const MAX_OPTIONS = 20;
/** The longest answer each type takes. */
export const ANSWER_MAX: Record<QuestionType, number> = { short: 300, long: 4000, choice: 200 };

export const OPENS_FOR_WORDS = {
  everyone: { label: "Everyone invited", hint: "Once it is done, the room opens for every invitee: one signatory signs for all of them." },
  each_person: { label: "Each person, themselves", hint: "It opens the room only for the person who did it; everyone else takes it too." },
} as const;

/** The owner's line under a step that keeps everyone out whatever they do. */
export const NOT_CONNECTED_NOTICE = "Not connected yet: while this step is in the gate, gated items stay locked for everyone.";

/**
 * The terms "opens after the NDA" starts a room with when it has none of its own (no NDA step, no NDA set on
 * its kind's preset, no deal to follow): a doc made in the room's space, the owner's to edit in place before
 * anyone accepts it. Plain mutual confidentiality, never Library's own policy.
 */
export const STARTER_TERMS_TITLE = "Confidentiality terms";
export const STARTER_TERMS = `# Confidentiality terms

What we share in this room is confidential. By accepting these terms you agree that:

1. You will use it only to consider working with us.
2. You will not share it outside your organisation, and inside it only with people who need it for that purpose and are bound to keep it confidential.
3. You will not copy it except as you need to for that purpose, and you will delete your copies if we ask.
4. This does not cover anything that is already public, that you already had, or that you are required by law to disclose.

These terms last for two years from the day you accept them.
`;
