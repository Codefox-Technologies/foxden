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
import { bulkAssignDeals, bulkMoveDeals, type BulkResult } from "@/modules/bulk/service";
import { dealInputSchema, dealUpdateSchema, moveDealSchema } from "@/modules/deals/validation";
import { features } from "@/config/env";
import { parseAmountToCentimes } from "@/common/money";
import { confirmPartnerPercentage, partnerPctCeiling } from "@/modules/partners/commission";
import { getSettings } from "@/modules/settings/registry";
import { recordPartnerPayout } from "@/modules/partners/payouts";
import { setReferralRevenueStart } from "@/modules/partners/referral-period";
import { addDealContact, removeDealContact } from "@/modules/deals/contacts";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { enforceRequired, RequiredFieldsError, type MissingField } from "@/modules/data-model/required";
import { startCall, type StartCallResult } from "@/modules/calls/click-to-call";
import { claimDial, type DialClaim } from "@/modules/document-views/dial";

/**
 * Confirm codes → human messages for the deal-page split form. The range
 * refusal is not here: its ceiling is a setting, so the action words it.
 */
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

export async function moveDealAction(input: {
  dealId: string;
  toStageId: string;
  lostReason?: string;
  /** The answer to "Was the earlier move a mistake?", sent on a move back. */
  earlierMoveWasMistake?: boolean;
}): Promise<{ ok: boolean; error?: string; missing?: MissingField[] }> {
  const user = await requireUser();
  const parsed = moveDealSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid input" };

  let result: Awaited<ReturnType<typeof moveDealStage>>;
  try {
    result = await db.transaction(async (tx) => {
      const moved = await moveDealStage(tx, {
        dealId: parsed.data.dealId,
        toStageId: parsed.data.toStageId,
        lostReason: parsed.data.lostReason,
        earlierMoveWasMistake: parsed.data.earlierMoveWasMistake,
        actorUserId: user.id,
      });
      // A stage that needs a blank required field refuses the move (Corwin).
      if (moved.ok) await enforceRequired(tx, "deal", parsed.data.dealId);
      return moved;
    });
  } catch (err) {
    // The fields come back too, for the board's and the page's fill-in popup.
    if (err instanceof RequiredFieldsError) return { ok: false, error: err.message, missing: err.missing };
    // Both callers (board drag, stage mover) already render `error`; without
    // this a failed move took the board down instead of snapping the card back.
    return { ok: false, ...actionError(err, "Could not move the opportunity.") };
  }
  revalidatePath("/deals");
  revalidatePath(`/deals/${input.dealId}`);
  // A win waiting for its agreed start asks for it in the move's fill-in popup, not only in Edit.
  if (!result.ok && result.error === AGREED_START_REFUSAL) {
    const label = OBJECTS.deal.fields.find((f) => f.key === "agreedStartAt")?.label ?? "Agreed start";
    return { ok: false, error: result.error, missing: [{ key: "agreedStartAt", label, type: "datetime", custom: false }] };
  }
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true };
}

/**
 * The partners module, checked on the way in.
 *
 * These three actions are bound on `/deals/<id>` — a CORE page — so neither
 * `src/proxy.ts` (which matches partner PATHS) nor a route guard ever sees
 * them: a server action is addressable by its id whether or not the card that
 * calls it renders. The cards are hidden on an instance with the module off;
 * this is the half that is not a rendering decision.
 */
function partnersOff(): boolean {
  return !features.module("partners");
}

/**
 * Set + confirm the partner percentage on a deal (admin or deal owner). Bound
 * with the deal id at the call site. Returns a friendly error for the split
 * form's `useActionState`; a success revalidates the page so the confirmed split
 * renders.
 */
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
 * Record a payout or clawback against a deal's partner (owner or deal owner).
 * The form collects a positive amount + a payout/clawback kind; a clawback is
 * stored as a negative minor-units entry. Bound with the deal id.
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
 * Set (or clear, with a blank) the date revenue was first collected from a
 * referred client — the start of the partner's referral period (Bastian #1/#7).
 * Bound with the deal id; admin or deal-owner only (enforced in the service,
 * and the form is only rendered for them).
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
    // forbidden / no partner / malformed date — the form isn't offered in those
    // cases, so this is defence in depth: swallow and re-render.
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
    // Blank means "the instance's default" — createDeal resolves it. Naming USD
    // here would hard-code Codefox's own billing currency back into the path
    // this PR just took it out of.
    currency: formData.get("currency") || undefined,
    expectedClose: formData.get("expectedClose") || "",
    location: formData.get("location") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  // The opportunities' own fields the form asked for, in the deal's transaction (Corwin).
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
  // Own fields too: the fill-in popup of a refused move sends them (Corwin); the Edit form sends none.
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

/** The fields the record page's Fields card and the list's cells edit in place (Corwin). */
const DEAL_INLINE_FIELDS = ["title", "value", "expectedClose", "location"] as const;

/** One opportunity field from the Fields card, alone, through the same update and checks as Edit. */
export async function patchDealFieldAction(dealId: string, field: (typeof DEAL_INLINE_FIELDS)[number], value: string): Promise<ActionState> {
  if (!DEAL_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  return submitOneField(updateDealAction, dealId, field, value);
}

/** The header's owner menu, as on the lead page: the owner alone, through the same update as Edit. */
export async function assignDealOwnerAction(dealId: string, ownerId: string): Promise<ActionState> {
  return submitOneField(updateDealAction, dealId, "ownerId", ownerId);
}

/**
 * Delete an opportunity from its More menu: a test or a mistake (`deleteDeal`
 * says what goes and what stays, and refuses one with signed paperwork or
 * partner payouts). Admins only, like `delete_deal`. Success lands on the list.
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
 * Delete selected from the Opportunities table. Each one in its own savepoint,
 * as the Leads list's bulk delete does, so one that is refused is kept and the
 * rest still go; the answer says how many went and why any stayed.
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

/** Assign to… on the table's bulk bar: each opportunity through the Owner cell's update. */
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

/** Move to stage… on the table's bulk bar: each opportunity through the board's move (`bulkMoveDeals`). */
export async function bulkMoveDealsAction(dealIds: string[], toStageId: string, lostReason?: string): Promise<BulkResult | { error: string }> {
  const user = await requireUser();
  try {
    const result = await db.transaction((tx) => bulkMoveDeals(tx, { dealIds, toStageId, lostReason, actorUserId: user.id }));
    revalidatePath("/deals");
    return result;
  } catch (err) {
    return actionError(err, "Could not move the opportunities.");
  }
}

/**
 * Save Bastian's Win-Back Hub (#4) loss capture on a closed-lost opportunity.
 * Empty inputs are normalised to null so a field can be cleared; the suggested
 * win-back date is validated as an ISO date by the schema.
 */
export async function updateWinbackAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  /**
   * Absent from the post is `undefined` — "leave this column alone" — while
   * present-and-blank is `null`, which clears it. It used to answer `null` to
   * both, so a form that rendered fewer fields than this action reads would
   * have wiped the rest on save.
   */
  const field = (name: string): string | null | undefined => {
    const v = formData.get(name);
    if (v === null) return undefined;
    return String(v).trim() || null;
  };
  /**
   * Six of these seven belong to the `winBack` module. `lostReason` does not —
   * it is on the deal's status badge on a core page, and its only other writers
   * are the prompt at stage move and the automation rules, so an instance with
   * win-back off still needs somewhere to correct a typo in it.
   */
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
  revalidatePath("/deals/win-back");
  return {};
}

/**
 * Bastian's "+ on the CONTACT card": put another person on this opportunity.
 *
 * The form posts either a lead id or a contact id — the picker offers both,
 * because the person you want to add is usually an open lead but not always.
 */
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

/** Take someone back off — and put their lead back where it was. */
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

/**
 * Confirm the stage a rule proposed — through `moveDealStage`, so its refusals
 * are this button's refusals — with the agreed start date the dialog asks for.
 */
export async function confirmProposalAction(
  proposalId: string,
  // Bound on the page, and only for the look of it: which deal is moved is the
  // proposal's, never an id that arrived from the browser.
  _dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const date = String(formData.get("agreedStart") ?? "");
  // Left empty is fine on an instance with no Pulse, the one thing that needs it.
  if ((date || features.pulseHandoff()) && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Pick the agreed start date." };
  let result: Awaited<ReturnType<typeof resolveProposal>>;
  try {
    result = await db.transaction((tx) =>
      // An emptied field is "none agreed", not "keep the deal's date" — it
      // arrives filled with that date. Pulse's instances never get this far empty.
      resolveProposal(tx, { proposalId, decision: "confirm", agreedStartDate: date || null, actorUserId: user.id }),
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
 * Play 15: the one automatic call a "they opened it" notification may place.
 * Every rule — a real view on an open deal, pressed by whoever it was for or an
 * admin, still unsigned, not dialled before — is `claimDial`'s, on the server;
 * this only places the call it allows.
 */
export async function dialFromViewAction(viewId: string): Promise<DialClaim | StartCallResult> {
  const user = await requireUser();
  const claim = await claimDial(db, { viewId, userId: user.id, role: user.role });
  if (!claim.ok) return claim;
  return startCall(db, { actorUserId: user.id, contactId: claim.contactId, field: claim.field });
}

/**
 * The Won column's ⋯ on the board (DEAL-16): whether a win needs a
 * company. The same service as `update_stage`, so the refusals are one. Admins only.
 */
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
 * The board's stage ⋯ (Anselm): what the stage is for, which every rule
 * reads instead of its name. The same service as Settings → Pipelines' popup
 * and `update_stage`, so the refusals are one. Admins only.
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
