/**
 * Next.js instrumentation — runs once when the server process starts. We use it
 * to validate configuration at boot (warn by default, fail-closed under
 * CONFIG_STRICT=error). Guarded to the Node.js runtime so the server-only config
 * module (which reads the DB/provider layer) never loads on the Edge runtime.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Retired env keys first, so every read below sees a renamed key under its
    // new name. Conflicting old/new values throw — boot refuses. Names only.
    const { applyRetiredKeys } = await import("@codefox/shared/env/retired.ts");
    const { env, warnings } = applyRetiredKeys(process.env, "recall");
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined && !process.env[key]) process.env[key] = value;
    }
    const { featureConfigWarnings } = await import("./lib/feature-schema");
    for (const warning of [...warnings, ...featureConfigWarnings()]) console.warn(`[config] ${warning}`);

    // Settings-backed config is read synchronously from a cache; fill it before anything reads config.
    const { loadAppSecrets } = await import("./lib/db");
    await loadAppSecrets();
    const { validateConfigOrWarn } = await import("./lib/config");
    validateConfigOrWarn();
    // Which way AI goes, in the suite's one wording (describeAiState, through
    // lib/ai-core.ts): Admin's gateway or off, and any retired AI key still
    // in .env, which nothing reads. Names only.
    const { aiBootLines } = await import("./lib/ai-core");
    const { adminGatewayConfigured } = await import("./lib/admin-llm");
    for (const line of aiBootLines(process.env, adminGatewayConfigured())) console.info(`[ai] ${line}`);
    // The local transcript-corrections pass (ARC-162): off unless both of its
    // keys are set; exactly one is a half-configured feature worth naming.
    const { transcribeLlmWarnings } = await import("./lib/corrections-config");
    for (const line of transcribeLlmWarnings()) console.warn(`[config] ${line}`);
    // Re-enqueue enhancement jobs a previous process (deploy roll, crash) left
    // queued/running — their state is persisted on the meeting rows.
    const { recoverPendingEnhancements } = await import("./lib/enhance-queue");
    void recoverPendingEnhancements();
    // And the full-recording re-transcribe passes (ARC-165) a previous process
    // left queued or running (lib/retranscribe-queue.ts).
    const { recoverPendingRetranscriptions } = await import("./lib/retranscribe-queue");
    void recoverPendingRetranscriptions();
    // And the recording imports (lib/import/queue.ts) a previous process left in flight, then the
    // scratch directories no live import owns, hourly from then on (lib/import/scratch.ts).
    const { recoverPendingImports } = await import("./lib/import/queue");
    const { startScratchSweepLoop } = await import("./lib/import/scratch");
    void recoverPendingImports().then(() => startScratchSweepLoop());
    // And the glossary scans a previous process left queued or running
    // (lib/glossary-scan.ts; the ledger is glossary_scans).
    const { recoverPendingGlossaryScans } = await import("./lib/glossary-scan");
    void recoverPendingGlossaryScans();
    // Encrypt transcript lines not yet on the current key (first boot after
    // upgrade, or after a key rotation). Background batches; reads of rows
    // still in plaintext work throughout (lib/transcript-crypto.ts).
    const { startTranscriptSealLoop } = await import("./lib/transcript-sweep");
    startTranscriptSealLoop();
    // Opt-in automatic updates (Settings → Updates). Does nothing until an
    // admin turns it on and the updater sidecar is running.
    const { startAutoUpdateLoop } = await import("./lib/auto-update");
    startAutoUpdateLoop();
    // Deleted meetings' videos that a delete could not reach (lib/recording-sweep.ts).
    const { startRecordingSweepLoop } = await import("./lib/recording-sweep");
    startRecordingSweepLoop();
    // The playground's retention (lib/playground-retention.ts): meetings past
    // PLAYGROUND_RETENTION_DAYS are deleted hourly. Nothing off the playground.
    const { startPlaygroundRetentionLoop } = await import("./lib/playground-retention");
    startPlaygroundRetentionLoop();
    // The bell's retention: feed rows past 30 days are swept every six hours (lib/notifications.ts).
    const { startNotificationSweepLoop } = await import("./lib/notifications");
    startNotificationSweepLoop();
    // The CRM bridge's retries, every minute, cron or no cron (lib/crm-outbox.ts).
    const { startCrmOutboxLoop } = await import("./lib/crm-outbox");
    startCrmOutboxLoop();
    // The calendar tick (import, auto-join, stuck-meeting sweep), every minute
    // from the process itself, so no install needs a host cron for it
    // (lib/calendar-sync-loop.ts; the cron route shares its gate).
    const { startCalendarSyncLoop } = await import("./lib/calendar-sync-loop");
    startCalendarSyncLoop();
    // The suite event feed's flush to Admin, every minute; idle without Admin (lib/suite-events.ts).
    const { startSuiteEventLoop } = await import("./lib/suite-events");
    startSuiteEventLoop();
    // Codefox Admin as the master for people (PEOPLE_MANAGED_BY=admin): the
    // grants' roles reach users.role every five minutes (lib/people-fold.ts).
    const { startPeopleFoldLoop } = await import("./lib/people-fold");
    startPeopleFoldLoop();
    // Optional distribution features recover through a generic lifecycle
    // seam. Disabled features are not imported into the running process.
    const { onServerStart } = await import("./features/server");
    void onServerStart();
  }
}
