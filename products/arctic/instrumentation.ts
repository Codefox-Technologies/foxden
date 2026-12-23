/** Only in the Node.js runtime: the server-only config module must never load on the Edge runtime. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // First, so every read below sees a renamed key under its new name. Conflicting old and new values refuse the
    // boot. Log names only.
    const { applyRetiredKeys } = await import("@codefox/shared/env/retired.ts");
    const { env, warnings } = applyRetiredKeys(process.env, "recall");
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined && !process.env[key]) process.env[key] = value;
    }
    for (const warning of warnings) console.warn(`[config] ${warning}`);

    // Settings-backed config is read synchronously from a cache; fill it before anything reads config.
    const { loadAppSecrets } = await import("./lib/db");
    await loadAppSecrets();
    const { validateConfigOrWarn } = await import("./lib/config");
    validateConfigOrWarn();
    // Log names only, never a value.
    const { aiBootLines } = await import("./lib/ai-core");
    const { adminGatewayConfigured } = await import("./lib/admin-llm");
    for (const line of aiBootLines(process.env, adminGatewayConfigured())) console.info(`[ai] ${line}`);
    // Off unless both of its keys are set; exactly one is worth a warning.
    const { transcribeLlmWarnings } = await import("./lib/corrections-config");
    for (const line of transcribeLlmWarnings()) console.warn(`[config] ${line}`);
    const { recoverPendingEnhancements } = await import("./lib/enhance-queue");
    void recoverPendingEnhancements();
    const { recoverPendingRetranscriptions } = await import("./lib/retranscribe-queue");
    void recoverPendingRetranscriptions();
    // A meeting whose end was claimed but whose notes were never queued.
    const { startInterruptedMeetingRecovery } = await import("./lib/bot-reaper");
    startInterruptedMeetingRecovery();
    const { startRecapRetryLoop } = await import("./lib/recap-email");
    startRecapRetryLoop();
    // Imports left in flight first, then the scratch directories no live import owns, hourly from then on.
    const { recoverPendingImports } = await import("./lib/import/queue");
    const { startScratchSweepLoop } = await import("./lib/import/scratch");
    void recoverPendingImports().then(() => startScratchSweepLoop());
    const { recoverPendingGlossaryScans } = await import("./lib/glossary-scan");
    void recoverPendingGlossaryScans();
    // Seals lines not yet on the current key, after an upgrade or a key rotation. Rows still in plaintext can be
    // read throughout.
    const { startTranscriptSealLoop } = await import("./lib/transcript-sweep");
    startTranscriptSealLoop();
    // Does nothing until an admin turns it on and the box updater is running.
    const { startAutoUpdateLoop } = await import("./lib/auto-update");
    startAutoUpdateLoop();
    const { startRecordingSweepLoop } = await import("./lib/recording-sweep");
    startRecordingSweepLoop();
    // Does nothing off the playground.
    const { startPlaygroundRetentionLoop } = await import("./lib/playground-retention");
    startPlaygroundRetentionLoop();
    const { startNotificationSweepLoop } = await import("./lib/notifications");
    startNotificationSweepLoop();
    const { startCrmOutboxLoop } = await import("./lib/crm-outbox");
    startCrmOutboxLoop();
    // Every minute from the process itself, so no install needs a host cron. The cron route shares its gate.
    const { startCalendarSyncLoop } = await import("./lib/calendar-sync-loop");
    startCalendarSyncLoop();
    const { startSuiteEventLoop } = await import("./lib/suite-events");
    startSuiteEventLoop();
    // Only with PEOPLE_MANAGED_BY=admin: the grants' roles reach users.role every five minutes.
    const { startPeopleFoldLoop } = await import("./lib/people-fold");
    startPeopleFoldLoop();
  }
}
