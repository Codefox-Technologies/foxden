import { cacheProfilePhoto } from "@/modules/contact-photos/capture";
import { db } from "@/db/client";
import { violatedConstraint } from "@codefox/shared/http/action";
import { defaultPipeline } from "@/modules/pipelines/service";
import { flagAllowed, keepFlag } from "@/modules/calls/blocked-numbers";
import { createInboundLead } from "@/modules/leads/service";
import { intakeLeadSource } from "@/modules/settings/registry";
import { findContactByLinkedin } from "@/modules/contacts/repository";
import { updateContact } from "@/modules/contacts/service";
import type { ContactInput } from "@/modules/contacts/validation";
import { enrichContact } from "./service";
import { cap, type CapturedProfile } from "./capture-util";
import { canonicalLinkedin, isLinkedinProfileUrl } from "./linkedin-url";


type CaptureInput = CapturedProfile & { actorUserId: string };

const blank = (v: string | null | undefined) => !v || v.trim() === "";

/**
 * By the index the violation names. A fixed email-then-phone order would drop a good email when the phone
 * collided. Any other index maps to undefined and the error is rethrown.
 */
const COLLIDING_FIELD: Record<string, "email" | "phone"> = {
  contacts_normalized_email_uq: "email",
  contacts_normalized_phone_uq: "phone",
};

/** About, headline and scraped personal website, capped. */
function composeNotes(input: CaptureInput): string | undefined {
  const web = cap(input.website, 300);
  return cap(
    [cap(input.headline, 300), cap(input.about, 4000), web ? `Website: ${web}` : undefined]
      .filter(Boolean)
      .join("\n\n"),
    8000,
  );
}

type CaptureResult =
  | {
      ok: true;
      alreadyExisted: true;
      contactId: string;
      filled: string[];
      /** Identifiers another contact already holds, so they were not saved. */
      conflicted?: string[];
      doNotCall?: boolean;
    }
  | {
      ok: true;
      alreadyExisted: false;
      leadId: string;
      contactId: string;
      enriched: boolean;
      filled: string[];
      creditsCharged: number;
      doNotCall: boolean;
      enrichNote?: string;
    }
  | { ok: false; reason: "invalid_url" | "no_pipeline"; detail?: string };

async function capturePhoto(input: CaptureInput, contactId: string): Promise<boolean> {
  if (!input.photoUrl) return false;
  try {
    return await cacheProfilePhoto({ contactId, photoUrl: input.photoUrl, profileUrl: input.url, source: input.photoSource === "apollo" ? "apollo" : "linkedin", actorUserId: input.actorUserId });
  } catch {
    // A missing or expired photo must not lose a captured lead.
    return false;
  }
}

/**
 * Every field is untrusted and capped. Dedups by the canonical LinkedIn URL first: a person already here
 * spends no credit. Otherwise a new owned lead, filled from the scrape, then enriched by Lusha, which only
 * fills blanks.
 */
export async function captureFromLinkedin(input: CaptureInput): Promise<CaptureResult> {
  if (!isLinkedinProfileUrl(input.url)) return { ok: false, reason: "invalid_url" };
  const linkedinUrl = canonicalLinkedin(input.url);
  // The providers the panel asked, as a person reads them.
  const provider = input.providers?.join(", ") || "Lusha";

  // Already here: no duplicate and no credit, but blank fields are filled. Never overwrites a value.
  const existing = await findContactByLinkedin(db, linkedinUrl);
  if (existing) {
    const patch: Partial<ContactInput> = {};
    const filled: string[] = [];
    const jobTitle = cap(input.jobTitle, 120);
    if (blank(existing.jobTitle) && jobTitle) {
      patch.jobTitle = jobTitle;
      filled.push("job title");
    }
    const location = cap(input.location, 200);
    if (blank(existing.location) && location) {
      patch.location = location;
      filled.push("location");
    }
    const notes = composeNotes(input);
    if (blank(existing.notes) && notes) {
      patch.notes = notes;
      filled.push("notes");
    }
    const company = cap(input.company, 200);
    if (!existing.companyId && company) {
      patch.companyName = company;
      filled.push("company");
    }
    const email = cap(input.email, 320);
    if (blank(existing.email) && email) {
      patch.email = email;
      filled.push("email");
    }
    const phone = cap(input.phone, 60);
    if (blank(existing.phone) && phone) {
      patch.phone = phone;
      filled.push("phone");
    }
    const directPhone = cap(input.directPhone, 60);
    if (blank(existing.directPhone) && directPhone) {
      patch.directPhone = directPhone;
      filled.push("direct phone");
    }
    const hqPhone = cap(input.hqPhone, 60);
    if (blank(existing.hqPhone) && hqPhone) {
      patch.hqPhone = hqPhone;
      filled.push("HQ phone");
    }
    // Set-only: nothing here clears a flag a rep set. A flag a manager allowed calls past is raised no more;
    // any other is kept, on a person marked already too.
    const flags = input.doNotCall === true && !(await flagAllowed(db, input.phone, existing.id));
    if (flags && !existing.doNotCall) patch.doNotCall = true;
    // Only the email and phone unique indexes can trip here. Drop the one the error names, one at a time:
    // dropping both would lose a good mobile, which click-to-call and call attribution need.
    const conflicted: string[] = [];
    if (flags) await db.transaction((tx) => keepFlag(tx, { provider, number: input.phone, contactId: existing.id, actorUserId: input.actorUserId }));
    if (filled.length > 0 || patch.doNotCall) {
      for (;;) {
        try {
          await db.transaction((tx) =>
            updateContact(tx, existing.id, patch, input.actorUserId, { attributeHistory: true }),
          );
          break;
        } catch (err) {
          // Only a unique violation on an identifier this patch still carries can be worked around; any other
          // failure must not come back as `{ ok: true }`. `violatedConstraint` walks `.cause`, because drizzle wraps
          // the driver error and the index name is not on the object caught here.
          const field = COLLIDING_FIELD[violatedConstraint(err) ?? ""];
          if (field === undefined || patch[field] === undefined) throw err;
          delete patch[field];
          const at = filled.indexOf(field);
          if (at >= 0) filled.splice(at, 1);
          conflicted.push(field);
          // The only trace that an identifier was dropped.
          console.warn(
            `[linkedin-capture] contact ${existing.id}: scraped ${field} belongs to another contact: not saved`,
          );
          // Nothing left worth writing: no update or audit row.
          if (filled.length === 0 && !patch.doNotCall) break;
        }
      }
    }
    if (await capturePhoto(input, existing.id)) filled.push("profile photo");
    return {
      ok: true,
      alreadyExisted: true,
      contactId: existing.id,
      filled,
      ...(conflicted.length > 0 ? { conflicted } : {}),
      doNotCall: existing.doNotCall || patch.doNotCall === true,
    };
  }

  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { ok: false, reason: "no_pipeline", detail: "run npm run db:bootstrap" };

  // The scraped first and last names, else the display name split.
  const nameParts = (input.name ?? "").trim().split(/\s+/).filter(Boolean);
  const firstName = cap(input.firstName, 120) ?? nameParts[0] ?? "LinkedIn";
  const lastName =
    cap(input.lastName, 120) ?? (nameParts.length > 1 ? nameParts.slice(1).join(" ") : "");

  const notes = composeNotes(input);
  // "linkedin" while it is one of the workspace's lead sources; otherwise none.
  const leadSource = await intakeLeadSource(db, "linkedin");

  const flags = input.doNotCall === true && !(await flagAllowed(db, input.phone));
  const { contactId, leadId } = await db.transaction(async (tx) => {
    const made = await createInboundLead(tx, {
      firstName,
      lastName,
      linkedinUrl,
      email: cap(input.email, 320) ?? null,
      phone: cap(input.phone, 60) ?? null,
      directPhone: cap(input.directPhone, 60) ?? null,
      hqPhone: cap(input.hqPhone, 60) ?? null,
      doNotCall: flags || undefined,
      jobTitle: cap(input.jobTitle, 120) ?? null,
      companyName: cap(input.company, 200) ?? null,
      location: cap(input.location, 200) ?? null,
      notes: notes ?? null,
      brandId: pipeline.brandId,
      source: "outbound",
      sourceDetail: "linkedin-capture",
      leadSource,
      actorUserId: input.actorUserId,
      ownerId: input.actorUserId,
      // Link prior calls and mail: we may have already called them.
      attributeHistory: true,
      skipFold: true,
      createSlaTask: false,
    });
    if (flags) await keepFlag(tx, { provider, number: input.phone, contactId: made.contactId, actorUserId: input.actorUserId });
    return made;
  });

  const photoFields = await capturePhoto(input, contactId) ? ["profile photo"] : [];

  // The extension already asked Lusha on the same account: asking again would charge again.
  if (input.providers?.includes("lusha")) {
    return {
      ok: true,
      alreadyExisted: false,
      leadId,
      contactId,
      enriched: false,
      filled: photoFields,
      creditsCharged: 0,
      doNotCall: flags,
      enrichNote: "extension",
    };
  }

  // A Lusha miss or a unique-index clash leaves the lead intact rather than failing the capture.
  try {
    const enriched = await enrichContact({
      contactId,
      actorUserId: input.actorUserId,
      attributeHistory: true,
    });
    if (enriched.ok) {
      return {
        ok: true,
        alreadyExisted: false,
        leadId,
        contactId,
        enriched: true,
        filled: [...photoFields, ...enriched.filled],
        creditsCharged: enriched.creditsCharged,
        // What is on the contact: a Lusha miss cannot un-flag them.
        doNotCall: flags || enriched.doNotCall,
      };
    }
    return {
      ok: true,
      alreadyExisted: false,
      leadId,
      contactId,
      enriched: false,
      filled: photoFields,
      creditsCharged: 0,
      doNotCall: flags,
      enrichNote: enriched.reason,
    };
  } catch (e) {
    return {
      ok: true,
      alreadyExisted: false,
      leadId,
      contactId,
      enriched: false,
      filled: photoFields,
      creditsCharged: 0,
      doNotCall: flags,
      enrichNote: e instanceof Error ? e.message : "enrich failed",
    };
  }
}
