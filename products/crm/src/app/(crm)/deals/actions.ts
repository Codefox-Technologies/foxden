"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { customFormValues } from "@/modules/custom-fields/values";
import { requireAdmin, requireUser } from "@/lib/session";
import { submitOneField } from "@/lib/record-field-actions";
import { updateStage } from "@/modules/pipelines/service";
import { moveDealStage, deleteDeal, updateDeal, updateWinbackFromInput, AGREED_START_REFUSAL } from "@/modules/deals/service";
import { createDealForPerson } from "@/modules/leads/service";
import { OBJECTS } from "@/modules/data-model/catalog";
import { resolveProposal } from "@/modules/deals/proposals";
import { bulkAssignDeals, bulkMoveDeals, bulkWinQuestion, type BulkResult, type BulkWinQuestion } from "@/modules/bulk/service";
import { dealInputSchema, dealUpdateSchema, moveDealSchema } from "@/modules/deals/validation";
import { features } from "@/config/env";
import { parseAmountToCentimes } from "@/common/money";
import { confirmPartnerPercentage, partnerPctCeiling } from "@/modules/partners/commission";
import { getSettings } from "@/modules/settings/registry";
import { recordPartnerPayout } from "@/modules/partners/payouts";
import { setReferralRevenueStart } from "@/modules/partners/referral-period";
import { addDealContact, removeDealContact } from "@/modules/deals/contacts";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { quoteFigure } from "@/modules/proposals/quote-figure";
import { quoteValueOnWin, takeQuoteValue, type QuoteValueQuestion } from "@/modules/proposals/deal-value";
import { enforceRequired, RequiredFieldsError, type MissingField } from "@/modules/data-model/required";
import { startCall, type StartCallResult } from "@/modules/calls/click-to-call";
import { claimDial, type DialClaim } from "@/modules/document-views/dial";

/** The range refusal is not here: its ceiling is a setting, so the action words it. */
const CONFIRM_PCT_ERRORS: Record<string, string> = {
  no_partner_attributed: "Attribute a partner before confirming a percentage.",
  partner_paid_fixed_amount: "This partner is paid a fixed amount per won deal: there is no share to agree.",
  forbidden: "Only a manager or the deal owner can confirm the split.",
  deal_not_found: "This opportunity no longer exists.",
  payouts_exist_confirm_required:
    "This deal already has payouts; tick the box to change the agreed percentage.",
};

const PAYOUT_ERRORS: Record<string, string> = {
  payout_amount_invalid: "Enter a valid amount.",
  payout_date_invalid: "Choose a value date.",
  no_partner_attributed: "Attribute a partner to this deal before recording a payout.",
  forbidden: "Only a manager or the deal owner can record a payout.",
  deal_not_found: "This opportunity no longer exists.",
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

class MoveRefused extends Error {
  constructor(readonly result: Awaited<ReturnType<typeof moveDealStage>>) {
    super("refused");
  }
}

export async function moveDealAction(input: {
  dealId: string;
  toStageId: string;
  lostReason?: string;
  /** The answer to "Was the earlier move a mistake?", sent on a move back. */
  earlierMoveWasMistake?: boolean;
  /** The answer to "Which value?": `keep`, or the figure taken (`quoteFigure`). */
  quoteValue?: string;
  /** YYYY-MM-DD, asked with a win: when it comes up for renewal. */
  renewsOn?: string;
}): Promise<{ ok: boolean; error?: string; missing?: MissingField[]; quoteValue?: QuoteValueQuestion }> {
  const user = await requireUser();
  const parsed = moveDealSchema.safeParse(input);
  if (!parsed.success || (input.renewsOn && !ISO_DAY.test(input.renewsOn))) return { ok: false, error: "Invalid input" };

  // A win is the figure the reports count: a quote that says another one is asked about first, and nothing
  // moves.
  const question = input.quoteValue === "keep" ? null : await quoteValueOnWin(db, parsed.data);
  // A figure that has changed since the person read it is asked about again.
  if (question && input.quoteValue !== quoteFigure(question)) return { ok: false, quoteValue: question };

  let result: Awaited<ReturnType<typeof moveDealStage>>;
  try {
    result = await db.transaction(async (tx) => {
      // First, so the win is recorded at the figure the person chose.
      if (question) await takeQuoteValue(tx, parsed.data.dealId, question, user.id);
      if (input.renewsOn) await updateDeal(tx, parsed.data.dealId, { renewsOn: input.renewsOn }, user.id);
      const moved = await moveDealStage(tx, {
        dealId: parsed.data.dealId,
        toStageId: parsed.data.toStageId,
        lostReason: parsed.data.lostReason,
        earlierMoveWasMistake: parsed.data.earlierMoveWasMistake,
        actorUserId: user.id,
      });
      // A stage that needs a blank required field refuses the move.
      if (moved.ok) await enforceRequired(tx, "deal", parsed.data.dealId);
      // Thrown, so a win that is refused leaves the value and the renewal as they were.
      else if (question || input.renewsOn) throw new MoveRefused(moved);
      return moved;
    }).catch((err) => {
      if (err instanceof MoveRefused) return err.result;
      throw err;
    });
  } catch (err) {
    // The fields come back too, for the fill-in popup.
    if (err instanceof RequiredFieldsError) return { ok: false, error: err.message, missing: err.missing };
    // Both callers render `error`; without this a failed move takes the board down.
    return { ok: false, ...actionError(err, "Could not move the opportunity.") };
  }
  revalidatePath("/deals");
  revalidatePath(`/deals/${input.dealId}`);
  if (!result.ok && result.error === AGREED_START_REFUSAL) {
    const label = OBJECTS.deal.fields.find((f) => f.key === "agreedStartAt")?.label ?? "Agreed start";
    return { ok: false, error: result.error, missing: [{ key: "agreedStartAt", label, type: "datetime", custom: false }] };
  }
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true };
}

/**
 * These actions are bound on `/deals/<id>`, a core page, so neither `src/proxy.ts` nor a route guard sees
 * them: a server action is addressable by its id whether or not its card renders.
 */
function partnersOff(): boolean {
  return !features.module("partners");
}

/** An admin or the deal owner. */
export async function confirmPartnerPercentageAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  if (partnersOff()) return { error: "Partner referrals are switched off on this instance." };
  const user = await requireUser();
  const partnerPct = String(formData.get("partnerPct") ?? "").trim();
  const extraConfirm = formData.get("extraConfirm") != null;
  try {
    await db.transaction((tx) =>
      confirmPartnerPercentage(
        tx,
        { dealId, partnerPct, extraConfirm },
        { userId: user.id, role: user.role },
      ),
    );
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    if (code === "partner_pct_out_of_range") {
      const max = partnerPctCeiling((await getSettings(db)).partnerCommissionPoolPct);
      return { error: `The partner percentage must be between 0 and ${max}.` };
    }
    return { error: CONFIRM_PCT_ERRORS[code] ?? "Could not confirm the split." };
  }
  revalidatePath(`/deals/${dealId}`);
  return {};
}

/**
 * An admin or the deal owner. The form takes a positive amount and a kind; a clawback is stored as a
 * negative minor-units entry.
 */
export async function recordPartnerPayoutAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  if (partnersOff()) return { error: "Partner referrals are switched off on this instance." };
  const user = await requireUser();
  const kind = String(formData.get("kind") ?? "payout");
  const amountRaw = String(formData.get("amount") ?? "").trim();
  const paidOn = String(formData.get("paidOn") ?? "").trim();
  const reference = String(formData.get("reference") ?? "").trim() || undefined;
  const notes = String(formData.get("notes") ?? "").trim() || undefined;

  let cents: bigint;
  try {
    cents = parseAmountToCentimes(amountRaw);
  } catch {
    return { error: "Enter a valid amount." };
  }
  if (cents <= 0n) return { error: "Enter a positive amount." };
  const amountCentimes = (kind === "clawback" ? -cents : cents).toString();

  try {
    await db.transaction((tx) =>
      recordPartnerPayout(
        tx,
        { dealId, amountCentimes, paidOn, reference, notes },
        { userId: user.id, role: user.role },
      ),
    );
  } catch (e) {
    const code = e instanceof Error ? e.message : "";
    return { error: PAYOUT_ERRORS[code] ?? "Could not record the payout." };
  }
  revalidatePath(`/deals/${dealId}`);
  return {};
}

/**
 * Set, or clear with a blank, the date revenue was first collected: the start of the partner's referral
 * period. Admin or deal owner only (enforced in the service).
 */
export async function setReferralRevenueStartAction(
  dealId: string,
  formData: FormData,
): Promise<void> {
  if (partnersOff()) return;
  const user = await requireUser();
  const date = String(formData.get("referralRevenueStartedOn") ?? "").trim();
  try {
    await db.transaction((tx) =>
      setReferralRevenueStart(tx, { dealId, date }, { userId: user.id, role: user.role }),
    );
  } catch {
  }
  revalidatePath(`/deals/${dealId}`);
}

export async function createDealAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = dealInputSchema.safeParse({
    title: formData.get("title"),
    pipelineId: formData.get("pipelineId"),
    stageId: formData.get("stageId") || undefined,
    contactId: formData.get("contactId"),
    ownerId: formData.get("ownerId") || undefined,
    value: formData.get("value") || undefined,
    // Blank means the instance's default, which createDeal resolves. Never name a currency here.
    currency: formData.get("currency") || undefined,
    expectedClose: formData.get("expectedClose") || "",
    location: formData.get("location") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const custom = customFormValues(formData, await activeCustomFields(db, "deal"));
  let dealId: string;
  try {
    dealId = await db.transaction(async (tx) => {
      const id = await createDealForPerson(tx, parsed.data, { actorUserId: user.id, source: "manual" });
      await setCustomValues(tx, { entity: "deal", recordId: id, values: custom, actorUserId: user.id });
      await enforceRequired(tx, "deal", id);
      return id;
    });
  } catch (err) {
    return actionError(err, "Failed to create deal");
  }
  revalidatePath("/deals");
  redirect(`/deals/${dealId}`);
}

export async function updateDealAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const agreedStart = formData.get("agreedStartAt");
  const agreedStartText = agreedStart === null ? undefined : String(agreedStart);
  const parsed = dealUpdateSchema.safeParse({
    title: String(formData.get("title") ?? "") || undefined,
    value: formData.get("value") !== null ? String(formData.get("value")) : undefined,
    currency: formData.get("currency") !== null ? String(formData.get("currency")) : undefined,
    ownerId:
      formData.get("ownerId") !== null ? String(formData.get("ownerId")) || null : undefined,
    expectedClose:
      formData.get("expectedClose") !== null
        ? String(formData.get("expectedClose")) || null
        : undefined,
    renewsOn: formData.get("renewsOn") !== null ? String(formData.get("renewsOn")) || null : undefined,
    location:
      formData.get("location") !== null ? String(formData.get("location")) || null : undefined,
    companyId:
      formData.get("companyId") !== null ? String(formData.get("companyId")) || null : undefined,
    agreedStartAt:
      agreedStartText === undefined
        ? undefined
        : agreedStartText || null,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  // The fill-in popup of a refused move sends these; the Edit form sends none.
  const custom = customFormValues(formData, await activeCustomFields(db, "deal"));
  try {
    await db.transaction(async (tx) => {
      if (Object.values(parsed.data).some((v) => v !== undefined)) await updateDeal(tx, dealId, parsed.data, user.id);
      await setCustomValues(tx, { entity: "deal", recordId: dealId, values: custom, actorUserId: user.id });
      await enforceRequired(tx, "deal", dealId, { ...parsed.data, ...custom });
    });
  } catch (err) {
    return actionError(err, "Failed to update deal");
  }
  revalidatePath(`/deals/${dealId}`);
  revalidatePath("/deals");
  return {};
}

const DEAL_INLINE_FIELDS = ["title", "value", "expectedClose", "location"] as const;

export async function patchDealFieldAction(dealId: string, field: (typeof DEAL_INLINE_FIELDS)[number], value: string): Promise<ActionState> {
  if (!DEAL_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  return submitOneField(updateDealAction, dealId, field, value);
}

export async function assignDealOwnerAction(dealId: string, ownerId: string): Promise<ActionState> {
  return submitOneField(updateDealAction, dealId, "ownerId", ownerId);
}

/**
 * Admins only. `deleteDeal` says what goes and what stays, and refuses one with signed paperwork or
 * partner payouts.
 */
export async function deleteDealAction(dealId: string): Promise<{ error?: string }> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => deleteDeal(tx, { dealId, actorUserId: admin.id }));
  } catch (err) {
    return actionError(err, "Could not delete the opportunity.");
  }
  revalidatePath("/deals");
  redirect("/deals");
}

/**
 * Each in its own savepoint, so one that is refused is kept and the rest still go; the answer says how
 * many went and why any stayed.
 */
export async function bulkDeleteDealsAction(
  dealIds: string[],
): Promise<{ deleted: number; kept: number; reasons: string[] }> {
  const admin = await requireAdmin();
  const ids = [...new Set((Array.isArray(dealIds) ? dealIds : []).map(String).filter(Boolean))];
  const reasons = new Set<string>();
  let deleted = 0;
  await db.transaction(async (tx) => {
    for (const dealId of ids) {
      try {
        await tx.transaction((sp) => deleteDeal(sp, { dealId, actorUserId: admin.id }));
        deleted += 1;
      } catch (err) {
        reasons.add(actionError(err, "Could not delete the opportunity.").error);
      }
    }
  });
  revalidatePath("/deals");
  return { deleted, kept: ids.length - deleted, reasons: [...reasons] };
}

export async function bulkAssignDealsAction(dealIds: string[], ownerId: string): Promise<BulkResult | { error: string }> {
  const user = await requireUser();
  try {
    const result = await db.transaction((tx) => bulkAssignDeals(tx, { dealIds, ownerId: ownerId || null, actorUserId: user.id }));
    revalidatePath("/deals");
    return result;
  } catch (err) {
    return actionError(err, "Could not change the owner.");
  }
}

export async function bulkWinQuestionAction(dealIds: string[], toStageId: string): Promise<BulkWinQuestion[] | { error: string }> {
  await requireUser();
  try {
    return await bulkWinQuestion(db, { dealIds, toStageId });
  } catch (err) {
    return actionError(err, "Could not move the opportunities.");
  }
}

export async function bulkMoveDealsAction(
  dealIds: string[],
  toStageId: string,
  answers: { lostReason?: string; /** The figures taken at "Which values?", by opportunity. */ quoteValues?: Record<string, string> } = {},
): Promise<BulkResult | { error: string }> {
  const user = await requireUser();
  try {
    const result = await db.transaction((tx) => bulkMoveDeals(tx, { dealIds, toStageId, lostReason: answers.lostReason, quoteValues: answers.quoteValues, actorUserId: user.id }));
    revalidatePath("/deals");
    return result;
  } catch (err) {
    return actionError(err, "Could not move the opportunities.");
  }
}

/** Empty inputs become null so a field can be cleared. */
export async function updateWinbackAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  /**
   * Absent from the post is `undefined` (leave the column alone); present and blank is `null`, which clears
   * it.
   */
  const field = (name: string): string | null | undefined => {
    const v = formData.get(name);
    if (v === null) return undefined;
    return String(v).trim() || null;
  };
  try {
    const saved = await db.transaction((tx) =>
      updateWinbackFromInput(
        tx,
        dealId,
        {
          lostReason: field("lostReason"),
          detailedExplanation: field("detailedExplanation"),
          objections: field("objections"),
          competitor: field("competitor"),
          previousProposal: field("previousProposal"),
          whatWouldChange: field("whatWouldChange"),
          suggestedWinbackDate: field("suggestedWinbackDate"),
        },
        user.id,
      ),
    );
    if (!saved.ok) return { error: saved.error };
  } catch (err) {
    return actionError(err, "Failed to save win-back details");
  }
  revalidatePath(`/deals/${dealId}`);
  return {};
}

/** The form posts a lead id or a contact id: the person to add is usually an open lead but not always. */
export async function addDealContactAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const pick = String(formData.get("pick") ?? "");
  const [kind, id] = pick.split(":");
  if ((kind !== "lead" && kind !== "contact") || !id) {
    return { error: "Choose someone to add." };
  }
  try {
    await db.transaction((tx) =>
      addDealContact(tx, {
        dealId,
        ...(kind === "lead" ? { leadId: id } : { contactId: id }),
        actorUserId: user.id,
      }),
    );
  } catch (err) {
    return actionError(err, "Could not add them.");
  }
  revalidatePath(`/deals/${dealId}`);
  revalidatePath("/leads");
  return {};
}

/** Puts their lead back where it was. */
export async function removeDealContactAction(
  dealId: string,
  contactId: string,
): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) =>
    removeDealContact(tx, { dealId, contactId, actorUserId: user.id }),
  );
  revalidatePath(`/deals/${dealId}`);
  revalidatePath("/leads");
}

/** Through `moveDealStage`, so its refusals are this button's refusals. */
export async function confirmProposalAction(
  proposalId: string,
  // Only for the look of it: which deal is moved is the proposal's, never an id from the browser.
  _dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const date = String(formData.get("agreedStart") ?? "");
  // Left empty is fine on an instance with no Pulse, the one thing that needs it.
  if ((date || features.pulseHandoff()) && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Pick the agreed start date." };
  const renewsOn = String(formData.get("renewsOn") ?? "");
  if (renewsOn && !ISO_DAY.test(renewsOn)) return { error: "Pick the renewal date." };
  let result: Awaited<ReturnType<typeof resolveProposal>>;
  try {
    result = await db.transaction((tx) =>
      // An emptied field is "none agreed", not "keep the deal's date": it arrives filled with that date.
      resolveProposal(tx, { proposalId, decision: "confirm", agreedStartDate: date || null, quoteValue: String(formData.get("quoteValue") ?? ""), renewsOn: renewsOn || null, actorUserId: user.id }),
    );
  } catch (err) {
    return actionError(err, "Could not confirm it.");
  }
  if (!result.ok) return { error: result.error };
  revalidatePath("/deals");
  revalidatePath(`/deals/${result.dealId}`);
  const won = features.pulseHandoff() ? "Marked won. Pulse hears it next." : "Marked won.";
  return { notice: result.won ? won : "Moved." };
}

export async function dismissProposalAction(
  proposalId: string,
  _dealId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  let result: Awaited<ReturnType<typeof resolveProposal>>;
  try {
    result = await db.transaction((tx) => resolveProposal(tx, { proposalId, decision: "dismiss", actorUserId: user.id }));
  } catch (err) {
    return actionError(err, "Could not dismiss it.");
  }
  if (!result.ok) return { error: result.error };
  revalidatePath(`/deals/${result.dealId}`);
  return {};
}

/**
 * The one automatic call a "they opened it" notification may place. Every rule is `claimDial`'s, on the
 * server; this only places the call it allows.
 */
export async function dialFromViewAction(viewId: string): Promise<DialClaim | StartCallResult> {
  const user = await requireUser();
  const claim = await claimDial(db, { viewId, userId: user.id, role: user.role });
  if (!claim.ok) return claim;
  return startCall(db, { actorUserId: user.id, contactId: claim.contactId, field: claim.field });
}

/** The same service as `update_stage`, so the refusals are one. Admins only. */
export async function setStageNeedsCompanyAction(stageId: string, needsCompany: boolean): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => updateStage(tx, stageId, { needsCompany }, user.id));
  } catch (err) {
    return actionError(err, "Could not change that.");
  }
  revalidatePath("/", "layout");
  return {};
}

/**
 * What the stage is for, which every rule reads instead of its name. The same service as `update_stage`.
 * Admins only.
 */
export async function setStageRoleAction(stageId: string, role: string | null): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => updateStage(tx, stageId, { role }, user.id));
  } catch (err) {
    return actionError(err, "Could not set that stage's role.");
  }
  revalidatePath("/", "layout");
  return {};
}
