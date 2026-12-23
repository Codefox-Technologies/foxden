import { aiClient } from "@/lib/ai/client";
import { aiStateLines, aiWarnings } from "@/lib/ai/config";
import { processNextAiRun } from "@/lib/ai/worker";
import { liveGrants, removals } from "@/lib/access/feed";
import { syncStaffRolesFromAdmin } from "@/lib/auth/service";
import { config } from "@/lib/config";
import { connectorEnabled } from "@/lib/connectors";
import { getDatabase, type Database } from "@/lib/db/client";
import { conn, inbox, KEEP_DAYS } from "@/lib/domain/notifications";
import { processOwnerLookups } from "@/lib/domain/owner-notice";
import { processReplyEmails } from "@/lib/email/reply-notifications";
import { emailAvailable, sendEmail } from "@/lib/email/transport";
import { mailbox } from "@/lib/mailbox/config";
import { processMail, sweepMail } from "@/lib/mailbox/inbound";
import { processEmailReplies } from "@/lib/mailbox/reply";
import { moveKnowledgeOriginals } from "@/lib/knowledge/originals";
import { checkKnowledgePages } from "@/lib/knowledge/pages";
import { directBackend } from "@/lib/slack/direct";
import { importSlackEnvironment, slackEnvironmentLog } from "@/lib/slack/environment";
import { processSlackInbound } from "@/lib/slack/inbound";
import { processSlackDeliveries, sweepSlackDeliveries } from "@/lib/slack/outbox";
import { startSlackSocket } from "@/lib/slack/socket";
import { suiteEventsConfig } from "@/lib/suite-events/emit";
import { flushSuiteEvents } from "@/lib/suite-events/producer";
import { deliverGrowthReports } from "@/lib/growth/whatsapp";
import { graphBackend } from "@/lib/whatsapp/graph";
import { processWhatsAppInbound } from "@/lib/whatsapp/inbound";
import { processWhatsAppDeliveries, sweepWhatsAppDeliveries } from "@/lib/whatsapp/outbox";
import { rename, writeFile } from "node:fs/promises";

/**
 * This module owns neither the process nor the database: it never exits, never closes the pool and never installs a
 * timer that kills the process.
 */

interface WorkerLoopOptions {
  db: Database;
  /** One pass of each loop, then done (`ai-worker.ts --once`). */
  once?: boolean;
  /** Called after each assistance iteration that did not throw: where either home writes its heartbeat file. */
  onTurn?: () => Promise<void>;
}

interface WorkerLoops {
  /** Stop starting new turns; the turn in flight finishes. */
  stop(): void;
  /** Resolves when every loop has ended and the Slack socket is closed. */
  done: Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function startWorkerLoops(options: WorkerLoopOptions): WorkerLoops {
  const { db, once = false } = options;
  const client = aiClient();
  // Key names and what to do about them, never a value: a retired AI line left in
  // .env (read by nothing: AI runs only through Codefox Admin's gateway).
  for (const warning of aiWarnings()) console.warn(`ai_config_warning: ${warning}`);
  // Every product states its AI mode the same way at start (the suite's describeAiState).
  for (const line of aiStateLines()) console.log(`ai_state: ${line}`);

  let stopping = false;

  // Reply emails ride the same loop on their own clock: a scan every 15 seconds is plenty against a one-minute delay,
  // and a failure there never stops assistance runs (or the reverse).
  const EMAIL_SCAN_MS = 15_000;
  let lastEmailScan = 0;
  async function replyEmails(): Promise<void> {
    if (!emailAvailable() || Date.now() - lastEmailScan < EMAIL_SCAN_MS) return;
    lastEmailScan = Date.now();
    try {
      await processReplyEmails(db, (message, displayName) => sendEmail(message, displayName));
    } catch {
      console.error("reply_email_scan_failed");
    }
  }
  // It rides the Slack loop rather than the assistance loop, whose turn writes the heartbeat: a slow feed poll must
  // not read as a dead worker.
  const STAFF_ROLES_MS = 5 * 60_000;
  let lastStaffRoles = 0;
  async function staffRoles(): Promise<void> {
    if (Date.now() - lastStaffRoles < STAFF_ROLES_MS) return;
    lastStaffRoles = Date.now();
    try {
      const { changed, refused, reactivated, deactivated = 0, kept = [] } = await syncStaffRolesFromAdmin(db, liveGrants, removals);
      if (changed || refused || reactivated || deactivated || kept.length) {
        console.log(`staff_roles_from_admin: ${changed} changed, ${refused} kept, ${reactivated} switched back on, ${deactivated} switched off, ${kept.length} kept on as the last manager`);
      }
    } catch {
      console.error("staff_roles_sync_failed");
    }
  }
  // The bell's notices past their 30 days, hourly, on the same loop (the feed's read path prunes nothing).
  const NOTIFICATION_SWEEP_MS = 60 * 60_000;
  let lastNotificationSweep = 0;
  async function notificationSweep(): Promise<void> {
    if (Date.now() - lastNotificationSweep < NOTIFICATION_SWEEP_MS) return;
    lastNotificationSweep = Date.now();
    try {
      const removed = await inbox.sweep(conn(db), new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000));
      if (removed) console.log(`staff_notifications_swept: ${removed}`);
    } catch {
      console.error("staff_notifications_sweep_failed");
    }
  }
  async function assistanceLoop(): Promise<void> {
    do {
      await replyEmails();
      try {
        const processed = await processNextAiRun(db, client);
        await options.onTurn?.();
        if (!processed && !once) await sleep(1_000);
      } catch {
        console.error("ai_worker_iteration_failed");
        if (!once) await sleep(1_000);
        else process.exitCode = 1;
      }
    } while (!stopping && !once);
  }
  // Its own loop, so a 45-second model call does not hold a notice back. Each turn takes accepted events first,
  // because an echo can settle an uncertain post, then up to ten deliveries.
  const slack = directBackend();
  // Socket Mode lives in this loop too (spec §5.7): one connection per worker process, opened only when the
  // connection says `socket`, and a no-op turn otherwise — so an HTTPS instance pays nothing for it.
  const socket = startSlackSocket(db, slack);
  const SLACK_IDLE_MS = 500;
  const SLACK_SWEEP_MS = 30_000;
  let lastSlackSweep = 0;
  async function slackLoop(): Promise<void> {
    do {
      try {
        if (Date.now() - lastSlackSweep >= SLACK_SWEEP_MS) {
          lastSlackSweep = Date.now();
          await sweepSlackDeliveries(db);
          // A WhatsApp claim whose worker died mid-send goes back to the queue on the same clock.
          await sweepWhatsAppDeliveries(db);
        }
        await staffRoles();
        await notificationSweep();
        await socket.turn();
        const inbound = await processSlackInbound(db, slack);
        const handled = inbound + (await processSlackDeliveries(db, slack));
        if (!handled && !once) await sleep(SLACK_IDLE_MS);
      } catch {
        console.error("slack_iteration_failed");
        if (!once) await sleep(SLACK_IDLE_MS);
      }
    } while (!stopping && !once);
  }
  // WhatsApp's two queues, on a loop of their own while the connector is allowed here (lib/connectors.ts): what the
  // webhook kept, then the replies waiting to go out. Apart from Slack's because the outbox paces a second between
  // two sends, and a backlog of replies must not hold a Slack notice back. Its lease sweep rides Slack's clock.
  const whatsApp = graphBackend();
  async function whatsAppLoop(): Promise<void> {
    if (!connectorEnabled("whatsapp")) return;
    do {
      try {
        let handled = (await processWhatsAppInbound(db, whatsApp)) + (await processWhatsAppDeliveries(db, whatsApp));
        // Then what Growth's outreach is to hear about its templates and the people it wrote to (0039).
        handled += await deliverGrowthReports(db);
        if (!handled && !once) await sleep(SLACK_IDLE_MS);
      } catch {
        console.error("whatsapp_iteration_failed");
        if (!once) await sleep(SLACK_IDLE_MS);
      }
    } while (!stopping && !once);
  }
  // Email's two queues, while an inbox has an address (lib/mailbox/config.ts): the mail that came, then the replies going
  // out. On a loop of its own: reading one asks the DNS for its sender's key and stores its files.
  const MAIL_SWEEP_MS = 60 * 60_000;
  async function mailLoop(): Promise<void> {
    if (!mailbox()) return;
    let lastSweep = 0;
    do {
      try {
        if (Date.now() - lastSweep >= MAIL_SWEEP_MS) {
          lastSweep = Date.now();
          await sweepMail(db);
        }
        const handled = (await processMail(db)) + (await processEmailReplies(db));
        if (!handled && !once) await sleep(SLACK_IDLE_MS);
      } catch {
        console.error("support_email_iteration_failed");
        if (!once) await sleep(SLACK_IDLE_MS);
      }
    } while (!stopping && !once);
  }
  // What Culpeo tells the suite (a conversation opened, resolved), posted to Foxden Admin every five seconds. On a
  // loop of its own, so a slow Admin holds back neither a Slack notice nor an assistance run, and no loop at all
  // while Admin is not connected. The flush never throws.
  const SUITE_EVENTS_MS = 5_000;
  let lastSuiteEvents = 0;
  async function suiteEventsLoop(): Promise<void> {
    if (!suiteEventsConfig()) return;
    do {
      if (Date.now() - lastSuiteEvents >= SUITE_EVENTS_MS) {
        lastSuiteEvents = Date.now();
        await flushSuiteEvents(db);
      }
      if (!once) await sleep(SLACK_IDLE_MS);
    } while (!stopping && !once);
  }

  // Whose client a new conversation's visitor is, asked of Fennec every five seconds (lib/domain/owner-notice.ts). On a
  // loop of its own: a slow Fennec holds nothing else back.
  const OWNER_LOOKUPS_MS = 5_000;
  async function ownerLookupsLoop(): Promise<void> {
    let last = 0;
    do {
      if (Date.now() - last >= OWNER_LOOKUPS_MS) {
        last = Date.now();
        try {
          await processOwnerLookups(db);
        } catch {
          console.error("owner_lookups_failed");
        }
      }
      if (!once) await sleep(SLACK_IDLE_MS);
    } while (!stopping && !once);
  }

  // Whether the pages Support answers from have changed in Library, every five minutes (lib/knowledge/pages.ts).
  const PAGES_MS = 5 * 60_000;
  async function knowledgePagesLoop(): Promise<void> {
    let last = 0;
    do {
      if (Date.now() - last >= PAGES_MS) {
        last = Date.now();
        try {
          await checkKnowledgePages(db);
        } catch {
          console.error("knowledge_pages_check_failed");
        }
      }
      if (!once) await sleep(SLACK_IDLE_MS);
    } while (!stopping && !once);
  }

  const ORIGINALS_MOVE_MS = 60_000;
  async function knowledgeOriginalsLoop(): Promise<void> {
    let lastPass = 0;
    let after: string | null = null;
    let left = 0;
    do {
      if (Date.now() - lastPass >= ORIGINALS_MOVE_MS) {
        lastPass = Date.now();
        try {
          const { moved, failed, next } = await moveKnowledgeOriginals(db, after);
          if (moved || failed) console.log(`knowledge_originals_moved: ${moved} moved, ${failed} left in their rows`);
          after = next;
          left += failed;
          if (next === null) {
            if (!left) return;
            left = 0;
          }
        } catch {
          console.error("knowledge_originals_move_failed");
        }
      }
      if (!once) await sleep(SLACK_IDLE_MS);
    } while (!stopping && !once);
  }

  async function run(): Promise<void> {
    // Slack's credentials from the install's environment, imported once (spec §12 item 7). Before the loops, so a
    // fresh box's first turn already has a connection; a failure here is logged and never stops the worker.
    try {
      const outcome = await importSlackEnvironment(db, slack);
      const line = slackEnvironmentLog(outcome);
      if (line) console.warn(line);
    } catch {
      console.error("slack_environment_import_failed");
    }
    try {
      await Promise.all([assistanceLoop(), slackLoop(), whatsAppLoop(), mailLoop(), suiteEventsLoop(), ownerLookupsLoop(), knowledgePagesLoop(), knowledgeOriginalsLoop()]);
    } finally {
      await socket.stop();
    }
  }

  return {
    stop: () => {
      stopping = true;
    },
    done: run(),
  };
}

const IN_APP_KEY = Symbol.for("communications.worker.inApp");

/**
 * SIGTERM and SIGINT only stop the loops from taking new turns: Next drains its requests and exits itself. A run cut
 * off by that exit is picked up after 90 seconds by `processNextAiRun`, and a Slack delivery by its sweep.
 */
export function startWorkerInApp(): void {
  const slot = globalThis as unknown as Record<symbol, WorkerLoops | undefined>;
  if (slot[IN_APP_KEY]) return;
  config(); // a bad environment fails here, loudly, as it does for the app
  // The app's healthcheck reads this file (docker-compose.deploy.yml), as the standalone worker's does.
  const heartbeat = process.env.COMMUNICATIONS_AI_WORKER_HEARTBEAT ?? "/tmp/communications-ai-worker-heartbeat";
  const onTurn = async () => {
    const temporary = `${heartbeat}.${process.pid}`;
    await writeFile(temporary, `${Date.now()}\n`, { mode: 0o600 });
    await rename(temporary, heartbeat);
  };
  const loops = startWorkerLoops({ db: getDatabase(), onTurn });
  slot[IN_APP_KEY] = loops;
  const stop = () => loops.stop();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  void loops.done.catch((err) => console.error("worker_in_app_ended:", err instanceof Error ? err.message : err));
}
