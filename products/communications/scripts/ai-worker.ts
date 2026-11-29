import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";
import { aiClient } from "@/lib/ai/client";
import { aiStateLines, aiWarnings } from "@/lib/ai/config";
import { liveGrants } from "@/lib/access/feed";
import { syncStaffRolesFromAdmin } from "@/lib/auth/service";
import { processNextAiRun } from "@/lib/ai/worker";
import { processReplyEmails } from "@/lib/email/reply-notifications";
import { sweepNotifications } from "@/lib/domain/notifications";
import { processStaffNotificationEmails } from "@/lib/email/staff-notifications";
import { emailAvailable, sendEmail } from "@/lib/email/transport";
import { directBackend } from "@/lib/slack/direct";
import { processSlackInbound } from "@/lib/slack/inbound";
import { processSlackDeliveries, sweepSlackDeliveries } from "@/lib/slack/outbox";
import { importSlackEnvironment, slackEnvironmentLog } from "@/lib/slack/environment";
import { startSlackSocket } from "@/lib/slack/socket";
import { sweepWhatsAppDeliveries } from "@/lib/whatsapp/outbox";
import { rename, unlink, writeFile } from "node:fs/promises";

const database = createDatabase(config().DATABASE_URL);
const client = aiClient();
// Key names and what to do about them, never a value: a retired AI line left in
// .env (read by nothing: AI runs only through Codefox Admin's gateway).
for (const warning of aiWarnings()) console.warn(`ai_config_warning: ${warning}`);
// Every product states its AI mode the same way at start (the suite's describeAiState).
for (const line of aiStateLines()) console.log(`ai_state: ${line}`);
const heartbeat = process.env.COMMUNICATIONS_AI_WORKER_HEARTBEAT ?? "/tmp/communications-ai-worker-heartbeat";
let stopping = false;
let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
function stop() {
  stopping = true;
  shutdownTimer ??= setTimeout(() => process.exit(1), 50_000);
  shutdownTimer.unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
async function markReady(): Promise<void> {
  const temporary = `${heartbeat}.${process.pid}`;
  await writeFile(temporary, `${Date.now()}\n`, { mode: 0o600 });
  await rename(temporary, heartbeat);
}
// Reply emails ride the same loop on their own clock: a scan every 15 seconds is plenty against a one-minute delay,
// and a failure there never stops assistance runs (or the reverse).
const EMAIL_SCAN_MS = 15_000;
let lastEmailScan = 0;
async function replyEmails(): Promise<void> {
  if (!emailAvailable() || Date.now() - lastEmailScan < EMAIL_SCAN_MS) return;
  lastEmailScan = Date.now();
  try {
    await processReplyEmails(database.db, (message, displayName) => sendEmail(message, displayName));
  } catch {
    console.error("reply_email_scan_failed");
  }
  // The bell's emails to staff (migration 0034) on the same clock, in their own try so one failing never stops the other.
  try {
    await processStaffNotificationEmails(database.db, (message, displayName) => sendEmail(message, displayName));
  } catch {
    console.error("staff_email_scan_failed");
  }
}
// Staff roles from Codefox Admin's live grants (STAFF_MANAGED_BY=admin; a no-op otherwise), every five minutes, so
// a role changed in Admin reaches a person who does not sign in again. It rides the Slack loop, beside the sweeps,
// rather than the assistance loop, whose turn writes the heartbeat: a slow feed poll must not read as a dead worker.
// A failure is logged as a code and retried next interval.
const STAFF_ROLES_MS = 5 * 60_000;
let lastStaffRoles = 0;
async function staffRoles(): Promise<void> {
  if (Date.now() - lastStaffRoles < STAFF_ROLES_MS) return;
  lastStaffRoles = Date.now();
  try {
    const { changed, refused, reactivated } = await syncStaffRolesFromAdmin(database.db, liveGrants);
    if (changed || refused || reactivated) console.log(`staff_roles_from_admin: ${changed} changed, ${refused} kept, ${reactivated} switched back on`);
  } catch {
    console.error("staff_roles_sync_failed");
  }
}
// The bell's rows past their 30 days, hourly, on the same loop (the feed's read path prunes nothing).
const NOTIFICATION_SWEEP_MS = 60 * 60_000;
let lastNotificationSweep = 0;
async function notificationSweep(): Promise<void> {
  if (Date.now() - lastNotificationSweep < NOTIFICATION_SWEEP_MS) return;
  lastNotificationSweep = Date.now();
  try {
    const removed = await sweepNotifications(database.db);
    if (removed) console.log(`staff_notifications_swept: ${removed}`);
  } catch {
    console.error("staff_notifications_sweep_failed");
  }
}
const once = process.argv.includes("--once");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function assistanceLoop(): Promise<void> {
  do {
    await replyEmails();
    try {
      const processed = await processNextAiRun(database.db, client);
      await markReady();
      if (!processed && !once) await sleep(1_000);
    } catch {
      console.error("ai_worker_iteration_failed");
      if (!once) await sleep(1_000);
      else process.exitCode = 1;
    }
  } while (!stopping && !once);
}
// Slack rides its own loop beside assistance, not behind it: a 45-second model call must not hold
// a notice back. Each turn takes accepted events first (an echo can settle an uncertain post), then up to ten
// deliveries. Idle it polls every 500 ms; with work it goes again at once. A failure is logged as a code and never
// stops the other loop. The sweeps (expired claims, retention) run on their own 30-second clock.
const slack = directBackend();
// Socket Mode lives in this loop too (spec §5.7): one connection per worker process, opened only when the
// connection says `socket`, and a no-op turn otherwise — so an HTTPS instance pays nothing for it.
const socket = startSlackSocket(database.db, slack);
const SLACK_IDLE_MS = 500;
const SLACK_SWEEP_MS = 30_000;
let lastSlackSweep = 0;
async function slackLoop(): Promise<void> {
  do {
    try {
      if (Date.now() - lastSlackSweep >= SLACK_SWEEP_MS) {
        lastSlackSweep = Date.now();
        await sweepSlackDeliveries(database.db);
        // A WhatsApp claim whose worker died mid-send goes back to the queue on the same clock.
        await sweepWhatsAppDeliveries(database.db);
      }
      await staffRoles();
      await notificationSweep();
      await socket.turn();
      const inbound = await processSlackInbound(database.db, slack);
      const handled = inbound + (await processSlackDeliveries(database.db, slack));
      if (!handled && !once) await sleep(SLACK_IDLE_MS);
    } catch {
      console.error("slack_iteration_failed");
      if (!once) await sleep(SLACK_IDLE_MS);
    }
  } while (!stopping && !once);
}
// Slack's credentials from the install's environment, imported once (spec §12 item 7). Before the loops, so a
// fresh box's first turn already has a connection; a failure here is logged and never stops the worker.
try {
  const outcome = await importSlackEnvironment(database.db, slack);
  const line = slackEnvironmentLog(outcome);
  if (line) console.warn(line);
} catch {
  console.error("slack_environment_import_failed");
}
try {
  await Promise.all([assistanceLoop(), slackLoop()]);
} finally {
  await socket.stop();
  if (shutdownTimer) clearTimeout(shutdownTimer);
  await unlink(heartbeat).catch(() => undefined);
  await database.close();
}
