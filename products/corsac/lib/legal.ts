/**
 * Versioned legal wording (spec §6): documents pin the version they were
 * signed under (documents.consentTextVersion / finishTextVersion), so a
 * future copy change NEVER rewrites what a past signer actually saw.
 * Amend by adding a version — existing entries are immutable history.
 */
export const CONSENT_TEXTS: Record<number, string> = {
  1: "I agree to use electronic records and signatures.",
};
export const FINISH_TEXTS: Record<number, string> = {
  1: "By clicking Finish, I agree to be legally bound by this document.",
};
export const CURRENT_CONSENT_VERSION = 1;
export const CURRENT_FINISH_VERSION = 1;

/**
 * The §8 test-mode watermark. Unversioned on purpose: it describes what the
 * instance did with the document, not what the signer agreed to, so there
 * is nothing for a document to pin. This exact sentence is sanctioned —
 * never paraphrase it, and never claim a document is "not legally binding".
 */
export const TEST_MODE_NOTICE =
  "Test document, not intended for execution. No trusted timestamp is applied.";
