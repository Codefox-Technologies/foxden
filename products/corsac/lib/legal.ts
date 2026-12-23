/**
 * Documents pin the version they were signed under (documents.consentTextVersion / finishTextVersion). Never
 * edit an entry: add a version, or a copy change would rewrite what a past signer saw.
 */
export const CONSENT_TEXTS: Record<number, string> = {
  1: "I agree to use electronic records and signatures.",
};
export const FINISH_TEXTS: Record<number, string> = {
  1: "By clicking Finish, I agree to be legally bound by this document.",
};

/**
 * Unversioned on purpose: it says what the instance did with the document, not what the signer agreed to. This
 * exact sentence is sanctioned: never paraphrase it, and never claim a document is "not legally binding".
 */
export const TEST_MODE_NOTICE =
  "Test document, not intended for execution. No trusted timestamp is applied.";
