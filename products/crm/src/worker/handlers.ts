import webpush from "web-push";
import { and, eq, isNotNull } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import { db } from "@/db/client";
import { activities, calls, companies, emailMessages, pushSubscriptions, tasks } from "@/db/schema";
import { env, features, vapidSubject } from "@/config/env";
import { brandSender, getSendingBrand } from "@/modules/brands/service";
import { evaluateRules, type TriggerContext } from "@/modules/automations/service";
import { processDelivery } from "@/modules/capture/service";
import { enqueueCallSignalExtraction, enrichCallFromTranscript } from "@/modules/calls/signals";
import { reclassifyConnectedVoicemail } from "@/modules/leads/call-outcomes";
import { callOutcomeWords } from "@/modules/settings/option-lists";
import { moveLeadForCall } from "@/modules/leads/outreach";
import { sweepNotRecorded } from "@/modules/meetings/service";
import { sweepNurtureAuto } from "@/modules/leads/nurture";
import { sttConfigFromEnv, transcribeAudioUrl } from "@/modules/calls/transcription";
import { redriveUntranscribedCalls } from "@/modules/calls/backfill";
import { relinkUnmatchedCalls } from "@/modules/calls/relink";
import { syncRolesFromAdmin } from "@/modules/access/people-from-admin";
import { reconcileCloudtalkCalls } from "@/modules/calls/cloudtalk-reconcile";
import { cloudtalkBasicAuth } from "@/modules/calls/cloudtalk";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { sendProposalPush } from "@/modules/deals/proposals";
import { enrichContact } from "@/modules/integrations/lusha/service";
import { runDealDates } from "@/modules/deals/date-rules";
import { runDealHealth } from "@/modules/deals/health";
import type { LeasedJob } from "@/modules/jobs/service";
import { markEmailFailed, markEmailSent } from "@/modules/messaging/service";
import { unsubscribeHeaders } from "@/modules/messaging/unsubscribe";
import { sendMail } from "@/modules/messaging/transport";
import { endSequences } from "@/modules/sequences/ended";
import { scanOverdueTasks, scanTaskReminders, sendTaskDigest } from "@/modules/tasks/service";
import { fetchCallTranscript } from "@/modules/calls/transcript";
import { cleanupAcquisitionData } from "@/modules/acquisition/maintenance";
import { enqueueJob } from "@/modules/jobs/service";
import { refreshContactPhotos } from "@/modules/contact-photos/service";
import { refreshBrandKit } from "@/modules/brand-kit/service";
import { getSettings } from "@/modules/settings/registry";
import { backfillContactHistory, runAutoSync, syncPersonFromArctic } from "@/modules/integrations/google/auto-sync";
import { backfillMicrosoftContact, runMicrosoftAutoSync, syncOutlookPersonFromArctic } from "@/modules/integrations/microsoft/sync";
import { sendPulseEvent } from "@/modules/pulse/handoff";
import { deliverCompanyEvent } from "@/modules/library/events";
import { deliverDocumentMove } from "@/modules/library/move-documents";

let vapidConfigured = false;
function ensureVapid(): void {
  if (vapidConfigured) return;
  webpush.setVapidDetails(vapidSubject(), env().VAPID_PUBLIC_KEY!, env().VAPID_PRIVATE_KEY!);
  vapidConfigured = true;
}

async function handleEmailSend(payload: Record<string, unknown>): Promise<void> {
  const emailMessageId = String(payload.emailMessageId);
  const msg = (await db.select().from(emailMessages).where(eq(emailMessages.id, emailMessageId)).limit(1))[0];
  if (!msg || msg.status !== "queued") return; // already sent or gone

  if (!features.email()) {
    // Feature degraded: record why, don't retry forever.
    await db.transaction((tx) => markEmailFailed(tx, emailMessageId, "Email disabled: neither RESEND_API_KEY nor SMTP_URL is set"));
    return;
  }

  const brand = await getSendingBrand(db, msg.brandId);
  if (!brand) throw new Error(`Brand ${msg.brandId} not found`);

  const { id } = await sendMail({
    from: brandSender(brand),
    to: msg.toEmail,
    subject: msg.subject,
    html: msg.bodyHtml,
    // Both parts, always: the template's own text where it has one, else the
    // HTML's words (`finishMail`), so the mail is readable in a text client
    // and never carries the HTML-only spam penalty. The
    // List-Unsubscribe pair makes the opt-out one click in Gmail/Apple Mail;
    // the footer link inside the body is the fallback for clients that never
    // surface the header.
    ...(msg.bodyText ? { text: msg.bodyText } : {}),
    headers: unsubscribeHeaders(msg.contactId),
    // A letter from the team to a person, and a reply is wanted: no automatic-mail headers, so an
    // out-of-office answer still comes back.
    byPerson: true,
  });

  await db.transaction((tx) => markEmailSent(tx, emailMessageId, id));
}

async function handlePushSend(payload: Record<string, unknown>): Promise<void> {
  if (!features.push()) return; // degraded: silently skip
  ensureVapid();

  const subscription = {
    endpoint: String(payload.endpoint),
    keys: { p256dh: String(payload.p256dh), auth: String(payload.auth) },
  };
  const body = JSON.stringify(payload.payload ?? {});
  // Absent means web-push's own defaults (four weeks, normal urgency). A
  // time-sensitive push sets both, so a phone that was off does not wake up to
  // "just now" tomorrow, and one that is asleep is woken now.
  const options = {
    ...(typeof payload.ttl === "number" ? { TTL: payload.ttl } : {}),
    ...(typeof payload.urgency === "string" ? { urgency: payload.urgency as "high" } : {}),
  };
  try {
    await webpush.sendNotification(subscription, body, options);
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 404 || statusCode === 410) {
      // Subscription expired — prune it, don't retry.
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, subscription.endpoint));
      return;
    }
    throw err;
  }
}

async function handleFetchTranscript(payload: Record<string, unknown>): Promise<void> {
  const callId = String(payload.callId ?? "");
  const url = typeof payload.url === "string" ? payload.url : "";
  if (!callId || !url) return;

  // Skip if the call is gone or already has a transcript (redelivery-safe).
  const row = (
    await db
      .select({
        transcript: calls.transcript,
        connected: calls.connected,
        outcome: calls.outcome,
        outcomeByHand: calls.outcomeByHand,
      })
      .from(calls)
      .where(eq(calls.id, callId))
      .limit(1)
  )[0];
  if (!row || row.transcript) return;

  const result = await fetchCallTranscript(url);
  if (result.status === "ok") {
    // Correct a voicemail guessed `call_connected` at ingest now the text is here.
    const corrected = reclassifyConnectedVoicemail(row.outcomeByHand ? null : row.outcome, result.text, await callOutcomeWords(db));
    const connected = corrected ? false : row.connected;
    await db.transaction(async (tx) => {
      await tx
        .update(calls)
        .set({
          transcript: result.text,
          ...(corrected ? { outcome: corrected, connected: false } : {}),
          updatedAt: new Date(),
        })
        .where(eq(calls.id, callId));
      // Transcript just landed → queue signal extraction (gated + connected-only).
      await enqueueCallSignalExtraction(tx, {
        callId,
        transcript: result.text,
        connected,
      });
      // The connected check is final now: the lead may move to Contacted.
      await moveLeadForCall(tx, callId);
    });
    console.log(
      `[worker] call.fetch_transcript stored ${result.text.length} chars for ${callId}` +
        (corrected ? " (reclassified voicemail → no_answer)" : ""),
    );
  } else if (result.status === "skip") {
    // Terminal, non-retryable (auth/not-found/not-text): log and let the job complete.
    console.log(`[worker] call.fetch_transcript skipped ${callId}: ${result.reason}`);
  } else {
    // Transient (timeout / 5xx / network): throw so the outbox retries (bounded).
    throw new Error(`transcript fetch: ${result.reason}`);
  }
}

/**
 * Transcribe a call's audio recording (job `call.transcribe`)
 * through Codefox Admin's `transcribe` tier (`sttConfigFromEnv`), and store it as
 * `calls.transcript`, then queue signal extraction. No-op when
 * transcription is off, the call is gone, or a transcript already landed. A
 * transient download/STT failure throws → the outbox retries (bounded); a
 * terminal one (bad URL, unauthorised, non-audio) is logged and completes.
 */
async function handleTranscribeAudio(payload: Record<string, unknown>): Promise<void> {
  const config = sttConfigFromEnv();
  if (!config) return;
  const callId = String(payload.callId ?? "");
  const audioUrl = typeof payload.audioUrl === "string" ? payload.audioUrl : "";
  if (!callId || !audioUrl) return;

  const row = (
    await db
      .select({
        transcript: calls.transcript,
        connected: calls.connected,
        outcome: calls.outcome,
        outcomeByHand: calls.outcomeByHand,
        ownerId: calls.ownerId,
      })
      .from(calls)
      .where(eq(calls.id, callId))
      .limit(1)
  )[0];
  if (!row || row.transcript) return; // gone or already transcribed (redelivery-safe)

  const result = await transcribeAudioUrl(audioUrl, config, { externalUserId: row.ownerId ?? undefined });
  if (result.status === "ok") {
    // Cap what we persist. Audio is size-capped (25 MB) so the text is loosely
    // bounded, but Whisper output has no explicit ceiling — clamp it like the
    // sibling transcript-fetch path so a pathological recording can't write an
    // unbounded blob to calls.transcript. (The Haiku input is re-capped to 12k.)
    const transcript = result.text.slice(0, 200_000);
    // The transcript is now readable: correct a voicemail that was guessed
    // `call_connected` from talk time at ingest → `no_answer` (and not connected,
    // so it also skips signal extraction below).
    const corrected = reclassifyConnectedVoicemail(row.outcomeByHand ? null : row.outcome, transcript, await callOutcomeWords(db));
    const connected = corrected ? false : row.connected;
    await db.transaction(async (tx) => {
      await tx
        .update(calls)
        .set({
          transcript,
          ...(corrected ? { outcome: corrected, connected: false } : {}),
          updatedAt: new Date(),
        })
        .where(eq(calls.id, callId));
      await enqueueCallSignalExtraction(tx, { callId, transcript, connected });
      // The connected check is final now: the lead may move to Contacted.
      await moveLeadForCall(tx, callId);
    });
    console.log(
      `[worker] call.transcribe stored ${transcript.length} chars for ${callId}` +
        (result.model ? ` (heard by ${result.model}, via Foxden Admin)` : "") +
        (corrected ? " (reclassified voicemail → no_answer)" : ""),
    );
  } else if (result.status === "skip") {
    console.log(`[worker] call.transcribe skipped ${callId}: ${result.reason}`);
  } else {
    throw new Error(`transcribe: ${result.reason}`);
  }
}

/**
 * Enrich a call from its transcript (job `call.extract_signals`): our own AI
 * **notes** (→ `ai_notes`/`ai_summary` + the timeline body, replacing CloudTalk's
 * paid Conversation Intelligence) plus the structured forecasting **signals** (→
 * `ai_signals`, the AI layer's "also use the transcripts" half) — one Haiku pass.
 * Gated, connected-only, and a no-op once done. A malformed reply throws → the
 * outbox retries (bounded).
 */
async function handleExtractCallSignals(payload: Record<string, unknown>): Promise<void> {
  if (!features.callSignalExtraction()) return;
  const callId = String(payload.callId ?? "");
  if (!callId) return;
  const row = (
    await db
      .select({
        transcript: calls.transcript,
        connected: calls.connected,
        aiSignals: calls.aiSignals,
        activityId: calls.activityId,
        dealId: calls.dealId,
        contactId: calls.contactId,
        provider: calls.provider,
        ownerId: calls.ownerId,
      })
      .from(calls)
      .where(eq(calls.id, callId))
      .limit(1)
  )[0];
  // Gone, no transcript, not a real conversation, or already enriched → nothing to do.
  if (!row || !row.transcript || !row.connected || row.aiSignals) return;

  const result = await enrichCallFromTranscript(row.transcript, fennecGatewayClient(), row.ownerId ?? undefined);
  if (!result) return; // gateway unconfigured or transcript too thin
  const { signals, notes } = result;
  if (row.provider !== "cloudtalk") {
    // Review F6 I-2: a provider that summarises its own calls (Cape's `call.analyzed`) already wrote the summary, the
    // follow-up and the timeline entry, with the agent's own note first. Fennec keeps only the signals it forecasts
    // from; replacing the rest would put a second model's words over the agent's. A call whose transcript went in the
    // meantime (Cape deleted it) takes nothing.
    await db
      .update(calls)
      .set({ aiSignals: signals, updatedAt: new Date() })
      .where(and(eq(calls.id, callId), isNotNull(calls.transcript)));
    console.log(`[worker] call.extract_signals enriched ${callId} (signals only: ${row.provider} wrote its own notes)`);
    return;
  }
  await db.transaction(async (tx) => {
    await tx
      .update(calls)
      .set({
        aiSignals: signals,
        // Our locally-generated notes/summary (were null — CloudTalk sends neither).
        aiNotes: notes || null,
        aiSummary: signals.headline,
        updatedAt: new Date(),
      })
      .where(eq(calls.id, callId));
    // Surface the notes on the matched contact's timeline (the call activity was
    // logged with only the rep's note, if any). Unmatched calls have no activity.
    if (row.activityId && notes) {
      await tx
        .update(activities)
        .set({ body: notes, outcomeSummary: signals.headline.slice(0, 500) })
        .where(eq(activities.id, row.activityId));
    }
  });
  console.log(`[worker] call.extract_signals enriched ${callId} (notes + signals)`);
}

/**
 * A partner referral, mailed to the inbox that has to ring back (Phase 3, S-6).
 *
 * One mail per lead CREATED — a folded submission never gets here, because a
 * referral that did not create a lead must not read like one that did. The
 * pop-up is not this job's: it went out with the lead, in the capture's own
 * transaction (`processWebsiteLead`), so no retry of the mail can repeat it.
 *
 * Not on the write path: the lead already exists and is already on the
 * partner's own list. No inbox set, or no mail provider on this instance, ends
 * the job quietly — that is how the instance is set up, not an outage, and no
 * retry would change it. Only the provider refusing the mail retries.
 */
async function handleReferralAlert(payload: Record<string, unknown>): Promise<void> {
  const leadId = String(payload.leadId ?? "");
  if (!leadId) return;
  const [{ getSettings }, { referralAlertBody, referralAlertFor, referralAlertSubject }, { sendAlertMail }] =
    await Promise.all([
      import("@/modules/settings/registry"),
      import("@/modules/portal/referral-alert"),
      import("@/modules/portal/mail"),
    ]);

  const { referralAlertEmail: to, leadNoun } = await getSettings(db);
  if (!to || !features.email()) return;
  const referral = await referralAlertFor(db, leadId);
  if (!referral) return;
  const { text, html } = referralAlertBody(referral.alert, undefined, leadNoun);
  const sent = await sendAlertMail(db, {
    brandId: referral.brandId,
    to,
    subject: referralAlertSubject(referral.alert),
    text,
    html,
  });
  // `sendAlertMail` turns every provider error into `false` so a Resend
  // outage cannot take the referral down with it. That is right for the LEAD and
  // wrong for this job: swallowing it here would mark the job done and log the
  // word "sent" for a mail nobody received. Throwing puts it on the outbox's
  // retry ladder, where a transient outage recovers by itself and a permanent
  // one is visible as a dead job rather than as silence.
  if (!sent) throw new Error(`referral alert for ${leadId} was not accepted`);
  console.log(`[worker] lead.referral_alert sent for ${leadId}`);
}

/**
 * The pop-up half of a missed-call rescue (play C1, I-6).
 *
 * It is a job rather than an inline `notifyUsers` so the outbox can carry two
 * rules for free: the unique idempotency key is the one-push-per-number-per-hour
 * cap, and `runAt` is quiet hours — a 03:00 call gets its task at 03:00 and its
 * pop-up when the working day starts. Which means the count has to be read HERE,
 * at send time, not at enqueue time: by morning the caller may have tried twice
 * more, and the notification that wakes somebody up should say so.
 *
 * The name is read here for the same reason, and from the task rather than the
 * payload: a later call in the same hour enqueues nothing (the cap), but it can
 * still link the task to a contact, and the pop-up should say what the task says.
 */
async function handleMissedCallPush(payload: Record<string, unknown>): Promise<void> {
  const externalNumber = String(payload.externalNumber ?? "");
  if (payload.waitingIn === "cape") return handleCapeMissedCallNotice(payload);
  const taskId = String(payload.taskId ?? "");
  if (!externalNumber || !taskId) return;
  const { recentAttemptsFrom } = await import("@/modules/calls/repeat-callers");
  const { rescueContactName } = await import("@/modules/calls/rescue");
  const { notifyByRule } = await import("@/modules/notifications/service");
  const { notificationRule } = await import("@/modules/notifications/rules");
  const { catalogue } = await import("@/common/catalogue");
  const { DEFAULT_LEAD_NOUN } = await import("@/modules/leads/noun");
  // The pop-up's words are the catalogue's (INT-12, the configuration plan's Day 8).
  const t = catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });
  await db.transaction(async (tx) => {
    const attempts = await recentAttemptsFrom(tx, externalNumber);
    const n = attempts.length;
    // Whom the missed-call rule tells, and at which attempt it turns urgent (PROC-17, migration 0176).
    const { escalateAt = 2 } = await notificationRule(tx, "missed_call");
    const [task] = await tx.select({ contactId: tasks.contactId, ownerId: tasks.ownerId }).from(tasks).where(eq(tasks.id, taskId)).limit(1);
    const caller = (await rescueContactName(tx, task?.contactId)) ?? externalNumber;
    await notifyByRule(tx, "missed_call", task?.ownerId, {
      title: n >= escalateAt ? t("missedCallRepeat", { caller, count: n }) : t("missedCall"),
      body: n >= escalateAt ? t("missedCallRepeatBody") : t("missedCallBody", { caller }),
      url: `/tasks/${taskId}`,
    });
  });
  console.log(`[worker] call.missed_push notified for ${externalNumber}`);
}

/**
 * A missed call that waits in Cape's Follow-ups (`tellOwnerCapeHasIt`): no task here, so the notice opens the person,
 * where Fennec says who in Cape has it. Only the person whose caller it is, and nobody when the rule tells nobody.
 */
async function handleCapeMissedCallNotice(payload: Record<string, unknown>): Promise<void> {
  const contactId = String(payload.contactId ?? "");
  const ownerId = String(payload.ownerId ?? "");
  if (!contactId || !ownerId) return;
  const { rescueContactName } = await import("@/modules/calls/rescue");
  const { notifyUsers } = await import("@/modules/notifications/service");
  const { notificationRule } = await import("@/modules/notifications/rules");
  const { catalogue } = await import("@/common/catalogue");
  const { DEFAULT_LEAD_NOUN } = await import("@/modules/leads/noun");
  const t = catalogue("popups", { leadNoun: DEFAULT_LEAD_NOUN });
  await db.transaction(async (tx) => {
    const rule = await notificationRule(tx, "missed_call");
    if (!rule.enabled || rule.audience === "nobody") return;
    const caller = (await rescueContactName(tx, contactId)) ?? String(payload.externalNumber ?? "");
    await notifyUsers(tx, [ownerId], { title: t("missedCall"), body: t("missedCallInCape", { caller }), url: `/contacts/${contactId}` });
  });
}

/** Enrich one contact from Lusha (bulk-enrich fans these out, staggered to respect
 * the rate limit). On a rate-limit we throw so the outbox retries later rather than
 * hammering Lusha; every other outcome (filled, no-match, …) is terminal. */
async function handleLushaEnrich(payload: Record<string, unknown>): Promise<void> {
  const contactId = String(payload.contactId ?? "");
  const actorUserId = String(payload.actorUserId ?? "");
  if (!contactId || !actorUserId) return;
  const res = await enrichContact({ contactId, actorUserId });
  if (!res.ok && res.reason === "rate_limited") {
    throw new Error("Lusha rate limited: retry this enrich later");
  }
  console.log(`[worker] lusha.enrich_contact ${contactId} → ${res.ok ? `filled ${res.filled.length}` : res.reason}`);
}

/** Kinds queued by an earlier build whose feature is gone: finished quietly rather than retried and reported. */
const RETIRED_JOBS: ReadonlySet<string> = new Set([
  "deal.predict",
  "forecast.snapshot",
  "insights.team_narrative",
  "acquisition.score",
  "acquisition.release_queued",
  "acquisition.health_scan",
  "acquisition.collect_first_party",
  // A copy of a document filed in Library while documents lived here: with Library connected they live there.
  "library.file",
]);

export async function dispatchJob(job: LeasedJob): Promise<void> {
  switch (job.kind) {
    case "email.send":
      await handleEmailSend(job.payload);
      break;
    case "push.send":
      await handlePushSend(job.payload);
      break;
    case "automation.evaluate":
      await db.transaction((tx) => evaluateRules(tx, job.payload as unknown as TriggerContext));
      break;
    case "stage_proposal.push":
      await sendProposalPush(db, String(job.payload.proposalId));
      break;
    case "pulse.opportunity_qualified":
    case "pulse.opportunity_won":
    case "pulse.opportunity_deleted":
      await sendPulseEvent(job.payload);
      break;
    case "library.company_event":
      console.log(`[worker] library.company_event ${String(job.payload.companyId)} → ${await deliverCompanyEvent(job.payload, db)}`);
      break;
    case "library.document_move":
      console.log(`[worker] library.document_move ${String(job.payload.documentId)} → ${await deliverDocumentMove(job.payload, db)}`);
      break;
    case "webhook.process":
      await db.transaction((tx) => processDelivery(tx, String(job.payload.deliveryId)));
      break;
    case "call.fetch_transcript":
      await handleFetchTranscript(job.payload);
      break;
    case "call.transcribe":
      await handleTranscribeAudio(job.payload);
      break;
    case "call.transcribe_backfill": {
      // Self-heal: resurrect dead/failed transcribe jobs for recent connected
      // calls that still have no transcript (e.g. long calls that timed out).
      const { queued, examined, waiting } = await redriveUntranscribedCalls(db);
      if (queued > 0)
        console.log(
          `[worker] call.transcribe_backfill re-drove ${queued}/${examined}` +
            (waiting ? ` (${waiting} not re-drivable)` : ""),
        );
      break;
    }
    case "call.relink_unmatched": {
      const { linked } = await relinkUnmatchedCalls(db, { run: true });
      if (linked.length) console.log(`[worker] call.relink_unmatched linked ${linked.length} call(s) to their person`);
      break;
    }
    case "call.reconcile_cloudtalk": {
      const auth = cloudtalkBasicAuth();
      if (!auth) break;
      const { filed, examined } = await reconcileCloudtalkCalls(db, { auth });
      if (filed) console.log(`[worker] call.reconcile_cloudtalk filed ${filed} call(s) the webhook missed, of ${examined}`);
      break;
    }
    case "call.extract_signals":
      await handleExtractCallSignals(job.payload);
      break;
    case "call.missed_push":
      await handleMissedCallPush(job.payload);
      break;
    case "call.settle_outreach": {
      // No transcript came within the hour, so the call's connected status is
      // final as it stands: a connected call moves the lead to Contacted.
      const callId = String(job.payload.callId ?? "");
      if (!callId) break;
      const moved = await db.transaction((tx) => moveLeadForCall(tx, callId));
      console.log(`[worker] call.settle_outreach ${callId}: ${moved ?? "nothing to move"}`);
      break;
    }
    case "lead.referral_alert":
      await handleReferralAlert(job.payload);
      break;
    case "notice.email": {
      // A bell notice mailed at once. NOT in a transaction: the provider's round trip sits in the middle.
      const { sendNoticeEmail } = await import("@/modules/notifications/email");
      console.log(`[worker] notice.email ${String(job.payload.userId)}: ${await sendNoticeEmail(db, job.payload)}`);
      break;
    }
    case "sequence.tick":
      // A tick an older build queued. Fennec sends no sequence step: whoever is still in one is ended, with a line on their record.
      await endSequences(db);
      break;
    case "growth.sequence_enrol":
    case "growth.sequence_stop": {
      // NOT in a transaction: Growth's round trip sits in the middle. A refusal throws, and the outbox retries.
      const { deliverToGrowth } = await import("@/modules/integrations/growth/sequences");
      await deliverToGrowth(job.kind === "growth.sequence_enrol" ? "enrol" : "stop", job.id, job.payload);
      break;
    }
    case "people.sync_from_admin": {
      const { changed, refused, reactivated, deactivated = 0, kept = [] } = await syncRolesFromAdmin(db);
      if (changed || refused || reactivated || deactivated || kept.length) {
        console.log(`[worker] people.sync_from_admin changed ${changed}, refused ${refused}, reactivated ${reactivated}, switched off ${deactivated}, kept on as the last admin ${kept.length}`);
      }
      break;
    }
    case "notifications.sweep": {
      const { sweepNotices } = await import("@/modules/notifications/inbox");
      const swept = await sweepNotices(db);
      if (swept) console.log(`[worker] notifications.sweep removed ${swept} bell row(s)`);
      break;
    }
    case "lead.rebook_sweep": {
      const swept = await sweepNotRecorded(db);
      if (swept.marked) console.log(`[worker] lead.rebook_sweep marked ${swept.marked} meeting(s) Not recorded`);
      break;
    }
    case "lead.nurture_sweep": {
      const swept = await sweepNurtureAuto(db);
      if (swept.parked || swept.returned) {
        console.log(`[worker] lead.nurture_sweep parked ${swept.parked}, returned ${swept.returned}`);
      }
      break;
    }
    case "sla.scan":
      await db.transaction((tx) => scanOverdueTasks(tx));
      break;
    case "task.reminders":
      await db.transaction((tx) => scanTaskReminders(tx));
      break;
    case "task.digest":
      await db.transaction((tx) => sendTaskDigest(tx, String(job.payload.date ?? businessDateString())));
      break;
    case "deal_dates.daily":
      // The day it runs, not the day it was queued for: a job made up late must not call a past date near.
      await db.transaction((tx) => runDealDates(tx, businessDateString()));
      break;
    case "deal_health.nightly":
      await db.transaction((tx) => runDealHealth(tx, String(job.payload.date ?? businessDateString())));
      break;
    case "engagement.recompute": {
      const { runEngagementRecompute } = await import("@/modules/integrations/google/engagement-job");
      const written = await db.transaction((tx) => runEngagementRecompute(tx));
      console.log(`[worker] engagement.recompute wrote ${written} company rows`);
      break;
    }
    case "paper.prepare": {
      // NOT in a transaction: the Corsac call sits between the read and the
      // write, and a network wait must not hold one open.
      const { runPaperPrepare } = await import("@/modules/paper/service");
      await runPaperPrepare(db, String(job.payload.paperId ?? ""), job);
      break;
    }
    case "paper.sync": {
      // Every open paper at 03:30; one when Corsac's webhook spoke about it.
      const { syncOpenPapers } = await import("@/modules/paper/send");
      const changed = await syncOpenPapers(db, new Date(), job.payload.paperId ? String(job.payload.paperId) : undefined);
      console.log(`[worker] paper.sync moved ${changed} papers`);
      break;
    }
    case "paper.template_check": {
      // NOT in a transaction: Corsac is asked first, and only the record and the notices are written in one.
      const { reportUnreadablePaperTemplates } = await import("@/modules/paper/send");
      const told = await reportUnreadablePaperTemplates(db);
      console.log(`[worker] paper.template_check told the managers about ${told.length} templates`);
      break;
    }
    case "corsac.view_push": {
      // Play 15: the pop-up for a signer opening a document, decided now —
      // switch, deal, still unsigned, working hours — not when it arrived.
      const activityId = String(job.payload.activityId ?? "");
      if (!activityId) break;
      const { sendViewPush } = await import("@/modules/document-views/push");
      const outcome = await db.transaction((tx) => sendViewPush(tx, activityId));
      console.log(`[worker] corsac.view_push ${activityId}: ${outcome ?? "no such view"}`);
      break;
    }
    case "corsac.view_brief": {
      const { sendViewBrief } = await import("@/modules/document-views/push");
      const sent = await db.transaction((tx) => sendViewBrief(tx));
      console.log(`[worker] corsac.view_brief sent ${sent} summaries`);
      break;
    }
    case "corsac.view_email": {
      // The same open, mailed the moment it lands. NOT in a transaction: the
      // provider's round trip sits between the reads and the answer. A refused
      // mail throws, onto the outbox's retry ladder.
      const activityId = String(job.payload.activityId ?? "");
      if (!activityId) break;
      const { sendViewEmail } = await import("@/modules/document-views/push");
      const outcome = await sendViewEmail(db, activityId);
      console.log(`[worker] corsac.view_email ${activityId}: ${outcome ?? "no such view"}`);
      break;
    }
    case "acquisition.cleanup":
      await db.transaction((tx) => cleanupAcquisitionData(tx));
      break;
    case "lusha.enrich_contact":
      await handleLushaEnrich(job.payload);
      break;
    case "company.contact_photos": {
      // Team pages: automatically only while contact_photo_auto_scrape is on,
      // always when somebody asked. Gravatar: only while gravatar_photos is on.
      const s = await getSettings(db);
      const site = job.payload.manual === true || s.contactPhotoAutoScrape;
      if (!site && !s.gravatarPhotos) break;
      const result = await refreshContactPhotos({
        companyId: typeof job.payload.companyId === "string" ? job.payload.companyId : null,
        ...(typeof job.payload.contactId === "string" ? { contactId: job.payload.contactId } : {}),
        force: job.payload.manual === true || job.payload.websiteChanged === true,
        site,
        gravatar: s.gravatarPhotos,
        actorUserId: typeof job.payload.actorUserId === "string" ? job.payload.actorUserId : null,
      });
      console.log(`[worker] company.contact_photos ${job.payload.companyId ?? job.payload.contactId}: ${result.saved} saved, ${result.reason}`);
      break;
    }
    case "company.brand_kit": {
      const s = await getSettings(db);
      const companyId = String(job.payload.companyId ?? "");
      // ponytail: the one gate for the automatic reads. Every trigger lands here (a
      // company created with a website, a website edited, an import filling a
      // blank one, a person with a work address joining a company with none),
      // and it is read when the job runs, so one queued before the switch went
      // off is skipped too. The jobs are still queued and drained as no-ops;
      // gate the enqueues if that traffic ever matters. Refresh,
      // a company's Refresh button and the logo backfill (manual) still read it.
      let res: Awaited<ReturnType<typeof refreshBrandKit>> | null = null;
      if (job.payload.manual !== true && !s.brandKitAutoScrape) {
        console.log(`[worker] company.brand_kit ${companyId} → skipped: brand_kit_auto_scrape is off`);
      } else if (job.payload.fromPeople === true && !s.companyWebsiteFromEmail) {
        console.log(`[worker] company.brand_kit ${companyId} → skipped: company_website_from_email is off`);
      } else if (job.payload.fromPeople === true && (await db.select({ website: companies.website }).from(companies).where(eq(companies.id, companyId)))[0]?.website) {
        console.log(`[worker] company.brand_kit ${companyId} → skipped: it has a website now`);
      } else {
        res = await refreshBrandKit({
          companyId,
          actorUserId: typeof job.payload.actorUserId === "string" ? job.payload.actorUserId : null,
        });
        console.log(`[worker] company.brand_kit ${companyId} → ${res.ok ? "scraped" : res.reason}${res.websiteFromPeople ? " (website from email)" : ""}`);
      }
      // The site's team pages, now that there is a site to read: after the
      // read, so a website it just filled in is there for them.
      const newSite = job.payload.fromPeople !== true || !!res?.websiteFromPeople;
      if (newSite && (s.contactPhotoAutoScrape || job.payload.photos === true)) {
        await enqueueJob(db, "company.contact_photos", { companyId, actorUserId: job.payload.actorUserId, websiteChanged: true, ...(job.payload.photos === true ? { manual: true } : {}) });
      }
      break;
    }
    case "google.auto_sync": {
      const s = await runAutoSync();
      console.log(
        `[worker] google.auto_sync users=${s.users} emails=${s.emails} events=${s.events}` +
          (s.errors.length ? ` errors=${s.errors.map((e) => e.userId).join(",")}` : ""),
      );
      break;
    }
    case "google.backfill_contact": {
      const contactId = String(job.payload.contactId);
      const s = await backfillContactHistory(contactId);
      console.log(`[worker] google.backfill_contact contact=${contactId} emails=${s.emails}`);
      break;
    }
    case "microsoft.auto_sync": {
      const s = await runMicrosoftAutoSync();
      console.log(
        `[worker] microsoft.auto_sync users=${s.users} emails=${s.emails} events=${s.events}` +
          (s.errors.length ? ` errors=${s.errors.map((e) => e.userId).join(",")}` : ""),
      );
      break;
    }
    case "calendar.from_arctic": {
      const userId = String(job.payload.userId);
      const errors = [];
      for (const sync of [syncPersonFromArctic, syncOutlookPersonFromArctic]) errors.push(...(await sync(userId)).errors);
      if (errors.length) console.log(`[worker] calendar.from_arctic errors=${errors.map((e) => e.userId).join(",")}`);
      break;
    }
    case "microsoft.backfill_contact": {
      const contactId = String(job.payload.contactId);
      const s = await backfillMicrosoftContact(contactId);
      console.log(`[worker] microsoft.backfill_contact contact=${contactId} emails=${s.emails}`);
      break;
    }
    default:
      if (RETIRED_JOBS.has(job.kind)) break;
      throw new Error(`Unknown job kind: ${job.kind}`);
  }
}
