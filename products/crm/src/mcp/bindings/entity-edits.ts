import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import type { WriteCaller } from "./kit";
import { db } from "@/db/client";
import { deleteActivity, updateActivityBody, writeAudit } from "@/modules/activities/service";
import { deleteCall, updateCall } from "@/modules/calls/service";
import { deleteMeeting } from "@/modules/capture/service";
import { fillCompanyBlanks, updateCompany } from "@/modules/companies/service";
import { addSiteContact, createSite, deleteSite, removeSiteContact, updateSite } from "@/modules/companies/sites";
import { companyUpdateSchema } from "@/modules/companies/validation";
import { addCompanyAlias, findOrCreateCompany, removeCompanyAlias } from "@/modules/contacts/service";
import { setCustomValues } from "@/modules/custom-fields/service";
import { enforceRequired } from "@/modules/data-model/required";
import { addDealContact, removeDealContact } from "@/modules/deals/contacts";
import { updateDeal } from "@/modules/deals/service";
import { updateLead } from "@/modules/leads/service";
import { createBundle, deleteBundle, removeBundleItem, setBundleItem, updateBundle } from "@/modules/products/bundles";
import { createPriceList, createProduct, deletePriceList, deleteProduct, removePrice, setPrice, updatePriceList, updateProduct } from "@/modules/products/service";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { quoteWords, wordsOf } from "../quote-words";
import { readQuoteBesideValue } from "@/modules/proposals/deal-value";
import { addBundleToQuote, addQuoteLine, createQuote, getQuote, QuoteError, removeQuoteLine, updateQuote, updateQuoteLine } from "@/modules/proposals/quotes";
import { deleteProposal } from "@/modules/proposals/service";

/** All-user, attributed to the caller. */
export function entityEditBindings({ actorUserId, adminOnly }: WriteCaller) {
  return {
    // Find-or-create by normalized name, so a second call with the same name returns the same company.
    createCompany: async ({ name, website, customFields, ...rest }) => ({
      companyId: await db.transaction(async (tx) => {
        const id = await findOrCreateCompany(tx, name, { website: website || undefined });
        // The rest fill a found company's blanks, as the New company form's do.
        await fillCompanyBlanks(tx, id, companyUpdateSchema.parse(rest), actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "company", recordId: id, values: customFields, actorUserId, onlyBlank: true });
        await enforceRequired(tx, "company", id);
        return id;
      }),
    }),
    updateCompany: async (input) => {
      const { id, customFields, addOtherNames = [], removeOtherNames = [], ...patch } = input;
      const names = addOtherNames.length + removeOtherNames.length > 0;
      const write = () => db.transaction(async (tx) => {
        // Re-validate (e.g. companySize) before writing.
        if ((!customFields && !names) || Object.values(patch).some((v) => v !== undefined)) {
          await updateCompany(tx, id, companyUpdateSchema.parse(patch), actorUserId);
        }
        for (const alias of removeOtherNames) await removeCompanyAlias(tx, { alias, companyId: id }, actorUserId);
        for (const alias of addOtherNames) await addCompanyAlias(tx, { alias, companyId: id }, actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "company", recordId: id, values: customFields, actorUserId });
        await enforceRequired(tx, "company", id, { ...patch, ...customFields });
        return { ok: true as const };
      });
      // Other names are a manager's, as on the company page.
      return names ? adminOnly(write) : write();
    },
    updateLead: async (input) => {
      // The person's fields are on update_lead's schema only to be refused here: a dropped parameter would
      // answer {ok:true} and save nothing. So is a call left with nothing to change, before anything is written.
      const { id, location, leadSource, vertical, companySize, customFields, ...person } = input;
      const builtIn = [location, leadSource, vertical, companySize].some((v) => v !== undefined);
      if (Object.values(person).some((v) => v !== undefined) || (!builtIn && !customFields)) {
        throw new ToolInputError(
          "This tool changes only location, leadSource, vertical, companySize and customFields, so nothing was saved. " +
            "A person's name, email and phone numbers are update_contact's, on the lead's contactId (get_lead returns it).",
        );
      }
      return db.transaction(async (tx) => {
        if (builtIn) await updateLead(tx, id, { location, leadSource, vertical, companySize }, actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "lead", recordId: id, values: customFields, actorUserId });
        await enforceRequired(tx, "lead", id, { location, leadSource, vertical, companySize, ...customFields });
        return { ok: true as const };
      });
    },
    updateDeal: (input) =>
      db.transaction(async (tx) => {
        const { dealId, customFields, ...patch } = input;
        if (!customFields || Object.values(patch).some((v) => v !== undefined)) await updateDeal(tx, dealId, patch, actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "deal", recordId: dealId, values: customFields, actorUserId });
        await enforceRequired(tx, "deal", dealId, { ...patch, ...customFields });
        return { ok: true as const };
      }),
    addDealContact: (input) =>
      db.transaction((tx) => addDealContact(tx, { ...input, actorUserId })),
    removeDealContact: (input) =>
      db.transaction((tx) => removeDealContact(tx, { ...input, actorUserId })),
    createSite: (input) => db.transaction((tx) => createSite(tx, input, actorUserId)),
    updateSite: (input) =>
      db.transaction(async (tx) => {
        const { siteId, ...patch } = input;
        await updateSite(tx, siteId, patch, actorUserId);
      }),
    deleteSite: (input) => db.transaction((tx) => deleteSite(tx, input.siteId, actorUserId)),
    addSiteContact: (input) =>
      db.transaction((tx) => addSiteContact(tx, { ...input, actorUserId })),
    removeSiteContact: (input) =>
      db.transaction((tx) => removeSiteContact(tx, { ...input, actorUserId })),
    createProduct: (input) => adminOnly(() => db.transaction((tx) => createProduct(tx, input, actorUserId))),
    updateProduct: ({ productId, ...patch }) =>
      adminOnly(() => db.transaction((tx) => updateProduct(tx, productId, patch, actorUserId))),
    deleteProduct: (input) =>
      adminOnly(() => db.transaction((tx) => deleteProduct(tx, input.productId, actorUserId))),
    createPriceList: (input) => adminOnly(() => db.transaction((tx) => createPriceList(tx, input, actorUserId))),
    updatePriceList: ({ priceListId, ...patch }) =>
      adminOnly(() => db.transaction((tx) => updatePriceList(tx, priceListId, patch, actorUserId))),
    deletePriceList: (input) =>
      adminOnly(() => db.transaction((tx) => deletePriceList(tx, input.priceListId, actorUserId))),
    setPrice: (input) => adminOnly(() => db.transaction((tx) => setPrice(tx, input, actorUserId))),
    removePrice: (input) => adminOnly(() => db.transaction((tx) => removePrice(tx, input, actorUserId))),
    createBundle: (input) => adminOnly(() => db.transaction((tx) => createBundle(tx, input, actorUserId))),
    updateBundle: ({ bundleId, ...patch }) =>
      adminOnly(() => db.transaction((tx) => updateBundle(tx, bundleId, patch, actorUserId))),
    deleteBundle: (input) => adminOnly(() => db.transaction((tx) => deleteBundle(tx, input.bundleId, actorUserId))),
    setBundleItem: (input) => adminOnly(() => db.transaction((tx) => setBundleItem(tx, input, actorUserId))),
    removeBundleItem: (input) =>
      adminOnly(() => db.transaction((tx) => removeBundleItem(tx, input, actorUserId))),
    createQuote: ({ dealId, ...input }) =>
      db.transaction((tx) => createQuote(tx, { ...input, dealId }, actorUserId)),
    addQuoteLine: (input) => db.transaction((tx) => addQuoteLine(tx, input, actorUserId)),
    addBundleToQuote: (input) => db.transaction((tx) => addBundleToQuote(tx, input, actorUserId)),
    sendQuote: async ({ toSign, ...input }) => {
      const [{ sendQuote }, { sendQuoteToSign }, t, [me]] = await Promise.all([
        import("@/modules/proposals/quote-mail"),
        import("@/modules/proposals/quote-sign"),
        quoteWords(),
        db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, actorUserId)).limit(1),
      ]);
      try {
        const sent = await (toSign ? sendQuoteToSign : sendQuote)(db, input, me!, t);
        const quote = await getQuote(db, input.quoteId);
        return { sent: true, ...sent, otherValue: quote && (await readQuoteBesideValue(db, quote.dealId)) };
      } catch (err) {
        // A refusal is a sentence for whoever asked.
        if (err instanceof QuoteError) throw new ToolInputError(err.message);
        throw err;
      }
    },
    sendFollowUp: async ({ dealId, ...input }) => {
      const [{ FollowUpError, sendFollowUp }, t, [me]] = await Promise.all([
        import("@/modules/meetings/follow-up"),
        wordsOf("agreed"),
        db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, actorUserId)).limit(1),
      ]);
      try {
        const subject = input.subject?.trim() || t("followUp.subject", { title: t("untitled") });
        return { sent: true, ...(await sendFollowUp(db, { ...input, subject, on: dealId ? { dealId } : { contactId: input.contactId } }, me!, t)) };
      } catch (err) {
        if (err instanceof FollowUpError) throw new ToolInputError(err.message);
        throw err;
      }
    },
    updateQuote: ({ quoteId, ...patch }) =>
      db.transaction((tx) => updateQuote(tx, quoteId, patch, actorUserId)),
    updateQuoteLine: ({ lineId, ...patch }) =>
      db.transaction((tx) => updateQuoteLine(tx, lineId, patch, actorUserId)),
    removeQuoteLine: (input) =>
      db.transaction((tx) => removeQuoteLine(tx, input.lineId, actorUserId)),
    // `deleteProposal`, not a quotes.ts call: it owns the draft-only rule and is the only thing that will
    // touch an uploaded document.
    deleteQuote: (input) =>
      db.transaction(async (tx) => ({
        removed: (await deleteProposal(tx, input.quoteId, actorUserId)) !== null,
      })),
    updateCall: (input) =>
      db.transaction(async (tx) => {
        const { callId, ...patch } = input;
        await updateCall(tx, callId, patch);
        await writeAudit(tx, {
          actorUserId,
          action: "call.updated",
          entityType: "call",
          entityId: callId,
          after: {
            outcome: patch.outcome ?? null,
            notesEdited: patch.notes !== undefined,
          },
        });
        return { ok: true as const };
      }),
    deleteCall: (input) =>
      db.transaction(async (tx) => {
        const ok = await deleteCall(tx, input.callId);
        if (ok)
          await writeAudit(tx, {
            actorUserId,
            action: "call.deleted",
            entityType: "call",
            entityId: input.callId,
          });
        return { ok };
      }),
    updateActivity: (input) =>
      db.transaction(async (tx) => {
        const ok = await updateActivityBody(tx, input.activityId, input.body);
        if (ok)
          await writeAudit(tx, {
            actorUserId,
            action: "activity.updated",
            entityType: "activity",
            entityId: input.activityId,
          });
        return { ok };
      }),
    deleteActivity: (input) =>
      db.transaction(async (tx) => {
        const row = await deleteActivity(tx, input.activityId);
        if (row)
          await writeAudit(tx, {
            actorUserId,
            action: "activity.deleted",
            entityType: "activity",
            entityId: input.activityId,
            before: { kind: row.kind, title: row.title },
          });
        return { ok: Boolean(row) };
      }),
    deleteMeeting: (input) =>
      db.transaction(async (tx) => {
        const res = await deleteMeeting(tx, input.meetingId);
        if (res.activities > 0)
          await writeAudit(tx, {
            actorUserId,
            action: "meeting.deleted",
            entityType: "meeting",
            entityId: input.meetingId,
            before: res,
          });
        return res;
      })
  } satisfies Partial<CrmWriteLayer>;
}

