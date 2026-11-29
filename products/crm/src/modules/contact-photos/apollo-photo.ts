import { canonicalLinkedin, isLinkedinProfileUrl } from "@/modules/integrations/lusha/linkedin-url";
import { normalizeName } from "./parse";

/** Reject mismatched provider identities before any image is attached. */
export function apolloPhoto(result: unknown, contact: { linkedinUrl: string | null; email: string | null; name: string }) {
  if (!result || typeof result !== "object") return null;
  const envelope = result as Record<string, unknown>;
  if (["low", "none"].includes(String(envelope.match_confidence))) return null;
  const person = envelope.person as Record<string, unknown> | undefined;
  if (!person || !["object"].includes(typeof person) || ["low", "none"].includes(String(person.match_confidence))) return null;
  if (typeof person.photo_url !== "string" || typeof person.linkedin_url !== "string" || !isLinkedinProfileUrl(person.linkedin_url)) return null;
  if (contact.linkedinUrl) {
    if (!isLinkedinProfileUrl(contact.linkedinUrl) || canonicalLinkedin(contact.linkedinUrl).toLowerCase() !== canonicalLinkedin(person.linkedin_url).toLowerCase()) return null;
  } else {
    if (!contact.email || typeof person.email !== "string" || person.email.toLowerCase() !== contact.email.toLowerCase() || typeof person.name !== "string" || normalizeName(person.name) !== normalizeName(contact.name)) return null;
  }
  return { photoUrl: person.photo_url, profileUrl: person.linkedin_url };
}
