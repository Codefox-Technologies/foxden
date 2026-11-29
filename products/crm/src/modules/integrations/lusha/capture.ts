import { cacheProfilePhoto } from "@/modules/contact-photos/capture";
import { db } from "@/db/client";
import { violatedConstraint } from "@codefox/shared/http/action";
import { defaultPipeline } from "@/modules/pipelines/service";
import { createInboundLead } from "@/modules/leads/service";
import { intakeLeadSource } from "@/modules/settings/registry";
import { findContactByLinkedin } from "@/modules/contacts/repository";
import { updateContact } from "@/modules/contacts/service";
import type { ContactInput } from "@/modules/contacts/validation";
import { enrichContact } from "./service";
import { cap, type CapturedProfile } from "./capture-util";
import { canonicalLinkedin, isLinkedinProfileUrl } from "./linkedin-url";

export { isLinkedinProfileUrl } from "./linkedin-url";

type CaptureInput = CapturedProfile & { actorUserId: string };

const blank = (v: string | null | undefined) => !v || v.trim() === "";

/**
 * Which scraped identifier a unique-index violation is about. postgres.js carries
 * the index name on the error (`errtableconstraint` fills it in even for a bare
 * unique index), and asking is the only honest answer: a fixed email-then-phone
 * ladder drops the good email whenever it is the PHONE that collided, and then
 * tells the rep the email is the one already on another contact. Any other index
 * is not something dropping an identifier would fix — it maps to undefined and
 * the error rethrows.
 */
const COLLIDING_FIELD: Record<string, "email" | "phone"> = {
  contacts_normalized_email_uq: "email",
  contacts_normalized_phone_uq: "phone",
};

/** About + headline (+ scraped personal website) → a single notes blob (capped). */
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
      /** Scraped identifiers another contact already holds, so they were NOT saved. */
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
    // A missing or expired photo must not lose a successfully captured lead.
    return false;
  }
}

/**
 * Capture a LinkedIn profile into the CRM. The extension scrapes the visited
 * profile and sends the fields here (all untrusted — capped on the way in). We
 * first dedup by the canonical LinkedIn URL: if the person is already a contact,
 * we stop (no duplicate, no credit spent) and hand back their id. Otherwise we
 * create a fresh, owned outbound lead PRE-FILLED with the scraped title / company /
 * location / About, then run Lusha enrichment by the linkedinUrl — which is
 * fill-blanks, so it adds email/phone without clobbering the scraped fields.
 */
export async function captureFromLinkedin(input: CaptureInput): Promise<CaptureResult> {
  if (!isLinkedinProfileUrl(input.url)) return { ok: false, reason: "invalid_url" };
  const linkedinUrl = canonicalLinkedin(input.url);

  // Dedup: already in the CRM? Don't create a duplicate or spend a credit — but DO
  // fill any BLANK fields on the existing contact from this fresh scrape (never
  // overwriting what a human already entered, per the standing fill-blanks rule).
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
    // Set-only, mirroring Lusha enrichment: a provider-flagged DNC raises the hard
    // flag; nothing ever clears one a rep already set.
    if (input.doNotCall === true && !existing.doNotCall) patch.doNotCall = true;
    // The only unique indexes this patch can trip are contacts_normalized_email_uq
    // and contacts_normalized_phone_uq. Drop the one the error NAMES, one at a
    // time: dropping the pair threw a perfectly good mobile away whenever only the
    // email clashed, and click-to-call plus CloudTalk inbound attribution both key
    // off contacts.phone — so the person stayed uncallable with nothing said
    // anywhere.
    const conflicted: string[] = [];
    if (filled.length > 0 || patch.doNotCall) {
      for (;;) {
        try {
          await db.transaction((tx) =>
            updateContact(tx, existing.id, patch, input.actorUserId, { attributeHistory: true }),
          );
          break;
        } catch (err) {
          // Only a unique violation on an identifier this patch still carries is a
          // collision to work around. A dropped connection, an index we never
          // anticipated, or one already dropped is a real failure and must not come
          // back as `{ ok: true }`.
          // `violatedConstraint` walks `.cause`: drizzle wraps the driver
          // error, so the index name is never on the object this catch is
          // handed. Reading it directly made this whole ladder dead code —
          // every real 23505 fell to the rethrow below and the capture failed
          // outright, losing the job title and location it could have saved.
          const field = COLLIDING_FIELD[violatedConstraint(err) ?? ""];
          if (field === undefined || patch[field] === undefined) throw err;
          delete patch[field];
          const at = filled.indexOf(field);
          if (at >= 0) filled.splice(at, 1);
          conflicted.push(field);
          // Nothing lands on a contact for a dropped identifier, so the log line
          // is the only trace this happened at all.
          console.warn(
            `[linkedin-capture] contact ${existing.id}: scraped ${field} belongs to another contact: not saved`,
          );
          // Nothing left worth writing: don't burn an update + audit row on it.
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

  // Prefer the scraped first/last; fall back to splitting the display name.
  const nameParts = (input.name ?? "").trim().split(/\s+/).filter(Boolean);
  const firstName = cap(input.firstName, 120) ?? nameParts[0] ?? "LinkedIn";
  const lastName =
    cap(input.lastName, 120) ?? (nameParts.length > 1 ? nameParts.slice(1).join(" ") : "");

  const notes = composeNotes(input);
  // "linkedin" while it is one of the workspace's lead sources; otherwise none.
  const leadSource = await intakeLeadSource(db, "linkedin");

  const { contactId, leadId } = await db.transaction((tx) =>
    createInboundLead(tx, {
      firstName,
      lastName,
      linkedinUrl,
      email: cap(input.email, 320) ?? null,
      phone: cap(input.phone, 60) ?? null,
      directPhone: cap(input.directPhone, 60) ?? null,
      hqPhone: cap(input.hqPhone, 60) ?? null,
      doNotCall: input.doNotCall === true || undefined,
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
      // Capturing someone we may have already called: link prior calls + mail.
      attributeHistory: true,
      skipFold: true,
      createSlaTask: false,
    }),
  );

  const photoFields = await capturePhoto(input, contactId) ? ["profile photo"] : [];

  // If the extension already asked Lusha itself (its own key, same account), a
  // server-side re-ask would answer the same and charge again — skip it. The lead
  // was created above already carrying everything the panel found.
  if (input.providers?.includes("lusha")) {
    return {
      ok: true,
      alreadyExisted: false,
      leadId,
      contactId,
      enriched: false,
      filled: photoFields,
      creditsCharged: 0,
      doNotCall: input.doNotCall === true,
      enrichNote: "extension",
    };
  }

  // Enrich by the LinkedIn URL. Degrade gracefully: a Lusha miss or a unique-index
  // clash (the revealed email already lives on another contact) leaves the named,
  // pre-filled lead intact rather than failing the whole capture.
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
        // The response must reflect what's ON the contact: the extension's flag
        // was persisted at create time, so a Lusha miss can't un-flag them.
        doNotCall: input.doNotCall === true || enriched.doNotCall,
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
      doNotCall: input.doNotCall === true,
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
      doNotCall: input.doNotCall === true,
      enrichNote: e instanceof Error ? e.message : "enrich failed",
    };
  }
}
