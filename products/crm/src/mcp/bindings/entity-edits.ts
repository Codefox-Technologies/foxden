import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import type { WriteCaller } from "./kit";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { deleteActivity, updateActivityBody, writeAudit } from "@/modules/activities/service";
import { deleteCall, updateCall } from "@/modules/calls/service";
import { deleteMeeting } from "@/modules/capture/service";
import { fillCompanyBlanks, updateCompany } from "@/modules/companies/service";
import { addSiteContact, createSite, deleteSite, removeSiteContact, updateSite } from "@/modules/companies/sites";
import { companyUpdateSchema } from "@/modules/companies/validation";
import { findOrCreateCompany } from "@/modules/contacts/service";
import { setCustomValues } from "@/modules/custom-fields/service";
import { enforceRequired } from "@/modules/data-model/required";
import { addDealContact, removeDealContact } from "@/modules/deals/contacts";
import { updateDeal } from "@/modules/deals/service";
import { enqueueJob } from "@/modules/jobs/service";
import { updateLead } from "@/modules/leads/service";
import { createBundle, deleteBundle, removeBundleItem, setBundleItem, updateBundle } from "@/modules/products/bundles";
import { createPriceList, createProduct, deletePriceList, deleteProduct, removePrice, setPrice, updatePriceList, updateProduct } from "@/modules/products/service";
import { addBundleToQuote, addQuoteLine, createQuote, removeQuoteLine, updateQuote, updateQuoteLine } from "@/modules/proposals/quotes";
import { deleteProposal } from "@/modules/proposals/service";

/** Go-live entity edits and location (all-user, attributed to the caller). */
export function entityEditBindings({ actorUserId, adminOnly }: WriteCaller) {
  return {
    // --- Go-live: entity edits + location (all-user, attributed to the caller) ---
    // What createCompanyAction does: find-or-create by normalized name, which is
    // also why a second call with the same name returns the same company.
    createCompany: async ({ name, website, customFields, ...rest }) => ({
      companyId: await db.transaction(async (tx) => {
        const id = await findOrCreateCompany(tx, name, { website: website || undefined });
        // The rest fill a found company's blanks, as the New company form's do (Corwin).
        await fillCompanyBlanks(tx, id, companyUpdateSchema.parse(rest), actorUserId);
        if (customFields) await setCustomValues(tx, { entity: "company", recordId: id, values: customFields, actorUserId, onlyBlank: true });
        await enforceRequired(tx, "company", id);
        return id;
      }),
    }),
    updateCompany: (input) =>
      db.transaction(async (tx) => {
        const { id, customFields, ...patch } = input;
        // Re-validate (e.g. companySize against its enum) before writing.
        if (!customFields || Object.values(patch).some((v) => v !== undefined)) {
          await updateCompany(tx, id, companyUpdateSchema.parse(patch), actorUserId);
        }
        if (customFields) await setCustomValues(tx, { entity: "company", recordId: id, values: customFields, actorUserId });
        await enforceRequired(tx, "company", id, { ...patch, ...customFields });
        return { ok: true as const };
      }),
    updateLead: async (input) => {
      // The SDK drops a parameter a tool does not take, so update_lead answered
      // {ok:true} to a person's email and saved nothing. The person's fields are
      // on its schema only to be refused here, and so is a call left with
      // nothing to change once the SDK has dropped what it does not take,
      // before anything is written.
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
    updateQuote: ({ quoteId, ...patch }) =>
      db.transaction((tx) => updateQuote(tx, quoteId, patch, actorUserId)),
    updateQuoteLine: ({ lineId, ...patch }) =>
      db.transaction((tx) => updateQuoteLine(tx, lineId, patch, actorUserId)),
    removeQuoteLine: (input) =>
      db.transaction((tx) => removeQuoteLine(tx, input.lineId, actorUserId)),
    // `deleteProposal`, not a quotes.ts call: it is the one removal path in the
    // app, it owns the draft-only rule, and it is the only thing that will
    // touch an uploaded document — every quote write refuses those.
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
      }),
    recomputeDealPrediction: async (input) => {
      // The worker skips the job while the module is off (`module_off`), so
      // answering enqueued:true sent an agent waiting for a prediction that was
      // never going to be made. Nothing is queued or audited.
      if (!features.module("insights")) return { enqueued: false, reason: "insights_off" };
      return db.transaction(async (tx) => {
        const jobId = await enqueueJob(
          tx,
          "deal.predict",
          { dealId: input.dealId },
          {
            idempotencyKey: `deal-predict:${input.dealId}:${Date.now()}`,
            maxAttempts: 3,
          },
        );
        await writeAudit(tx, {
          actorUserId,
          action: "deal.prediction_requested",
          entityType: "deal",
          entityId: input.dealId,
        });
        return { enqueued: jobId !== null };
      });
    },
  } satisfies Partial<CrmWriteLayer>;
}

