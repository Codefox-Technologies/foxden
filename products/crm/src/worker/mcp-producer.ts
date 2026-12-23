import { env, features } from "@/config/env";
import { db } from "@/db/client";
import {
  applyDirective,
  loadCursor,
  markOutboxPosted,
  readOutboxPending,
  recordOutboxFailure,
  saveCursor,
} from "@/modules/mcp-directives/service";
import {
  createMcpDirectiveApplier,
  createMcpEventProducer,
} from "@codefox/shared/contracts/mcp-events-client";
import { sleep } from "./sleep";

/**
 * Polls Admin's directives and flushes the MCP audit outbox to it (idempotent there by
 * `(app, requestId)`). Without `ADMIN_ORIGIN` and `CODEFOX_AUTH_FEED_SECRET` every tick is a no-op. Its
 * own loop, so a slow Admin cannot back the job dispatcher up.
 */

const TICK_MS = 60_000;

export async function startMcpProducer(signal: AbortSignal): Promise<void> {
  if (!features.mcpAuditRail()) {
    console.log(
      "[mcp-producer] ADMIN_ORIGIN or CODEFOX_AUTH_FEED_SECRET unset; audit rail idle",
    );
    return;
  }

  const e = env();
  // Both are guaranteed by features.mcpAuditRail().
  const adminOrigin = e.ADMIN_ORIGIN!;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;

  const producer = createMcpEventProducer({
    adminOrigin,
    secret,
    app: "fennec",
    store: {
      readPending: (limit) => readOutboxPending(db, limit),
      markPosted: (ids) => markOutboxPosted(db, ids),
      recordFailure: (ids, error) => recordOutboxFailure(db, ids, error),
    },
  });

  const applier = createMcpDirectiveApplier({
    adminOrigin,
    secret,
    app: "fennec",
    cursor: {
      load: () => loadCursor(db),
      save: (cursor) => saveCursor(db, cursor),
    },
    apply: (directive) => applyDirective(db, directive),
  });

  console.log(`[mcp-producer] audit rail active: admin=${adminOrigin}, interval=${TICK_MS}ms`);

  while (!signal.aborted) {
    try {
      // Poll first so a fresh `key.disable` takes effect before the next batch of events lands. On error the
      // shared helper logs and returns.
      const applyResult = await applier.poll();
      if (!applyResult.ok) {
        console.warn(`[mcp-producer] directive poll: ${applyResult.error}`);
      } else if (applyResult.applied > 0) {
        console.log(
          `[mcp-producer] applied ${applyResult.applied} directive(s), cursor=${applyResult.cursor}`,
        );
      }

      const flushResult = await producer.flush();
      if (!flushResult.ok) {
        console.warn(`[mcp-producer] flush: ${flushResult.error}`);
      } else if (flushResult.posted > 0) {
        console.log(`[mcp-producer] posted ${flushResult.posted} event(s)`);
      }
    } catch (err) {
      console.error("[mcp-producer] tick error:", err);
    }

    await sleep(TICK_MS, signal);
  }
  console.log("[mcp-producer] stopped");
}
