import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createAccessFeedClient, memoryFeedStore } from "@codefox/shared/contracts/feed-client.ts";
import { enforcementMode } from "@/lib/access/feed";
import { writeAudit } from "@/lib/audit/write";
import { OutreachMailError } from "@/lib/outbound/mail/provider";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { homeChecks, outreachMailboxes, SUITE_SERVICE_ID } from "@/lib/db/schema";
import { checkService } from "@/lib/delivery/services";
import { readFennecAgain } from "@/lib/fennec/link";
import { readSourceNow } from "@/lib/listening/sources/state";
import { checkSendingDomain } from "@/lib/mail/domains";
import { memberBookingLink } from "@/lib/outbound/arctic";
import { checkOutreachDomain } from "@/lib/outbound/domains";
import { culpeoTemplates } from "@/lib/outbound/engine/whatsapp";
import { mailboxProvider } from "@/lib/outbound/mailboxes";
import { checkPageDomain } from "@/lib/pages/domains";
import { checkAdAccount } from "@/lib/paid/accounts";
import { checkZernioKey } from "@/lib/paid/apps";
import { checkAccount } from "@/lib/social/accounts";
import { checkSlot } from "@/lib/social/app-checks";
import { APP_SLOTS } from "@/lib/social/clients";
import { feedCheckId } from "./shared";
import type { LastCheck } from "./health";
import { recordStartProgress, startSteps, type StartStepId } from "./start";

type Outcome = NonNullable<LastCheck["result"]> | "incomplete" | "recorded" | "queued" | "alreadyAsked" | "waiting" | "refresh";

async function check(db: Db, by: User, step: StartStepId, id: string, batch: boolean): Promise<Outcome> {
  if (!id) return "refresh";
  switch (step) {
    case "posting":
      if (!Object.hasOwn(APP_SLOTS, id)) return "refresh";
      return "error" in await checkSlot(db, by, id as keyof typeof APP_SLOTS, { batch }) ? "incomplete" : "recorded";
    case "social_account": {
      const account = await checkAccount(db, id, { by, reportTransient: true });
      // The network keeps when a connection first broke, even when it refuses the next check too.
      return "error" in account ? "incomplete" : account.state === "broken" ? "failed" : "recorded";
    }
    case "ad_key":
      return "error" in await checkZernioKey(db, by, undefined, batch) ? "incomplete" : "recorded";
    case "ad_account":
      return "error" in await checkAdAccount(db, by, id) ? "incomplete" : "recorded";
    case "mail":
      if (id === SUITE_SERVICE_ID) return "refresh";
      return "error" in await checkService(db, by, id, undefined, { batch, reportTransient: true }) ? "incomplete" : "recorded";
    case "domain":
      return "error" in await checkSendingDomain(db, by, id, {}, undefined, batch) ? "incomplete" : "recorded";
    case "outreach_domain":
      return "error" in await checkOutreachDomain(db, by, id, {}, undefined, batch) ? "incomplete" : "recorded";
    case "mailbox": {
      const [row] = await db.select().from(outreachMailboxes).where(and(eq(outreachMailboxes.id, id),
        eq(outreachMailboxes.state, "active"), isNull(outreachMailboxes.removedAt)));
      if (!row) return "refresh";
      const provider = mailboxProvider(row);
      if (!provider) return "incomplete";
      try {
        await provider.verify();
      } catch (error) {
        return error instanceof OutreachMailError && (error.failure === "login" || error.failure === "setup") ? "failed" : "incomplete";
      }
      return "answered";
    }
    case "culpeo": {
      const answer = await culpeoTemplates();
      if (!answer) return "incomplete";
      if (!answer.ok) return "failed";
      return answer.templates.some((t) => t.status.toLowerCase() === "approved") ? "answered" : "no_template";
    }
    case "arctic": {
      const answer = await memberBookingLink(by.email);
      if (!answer.ok) return answer.why === "refused" ? "failed" : "incomplete";
      return answer.url ? "answered" : "no_link";
    }
    case "page_domain":
      return "error" in await checkPageDomain(db, by, id, undefined, true) ? "incomplete" : "recorded";
    case "sources":
      return "error" in await readSourceNow(db, by, id) ? "waiting" : "queued";
    case "fennec": {
      const read = await readFennecAgain(db, by, batch);
      return "error" in read ? "waiting" : read.queued ? "queued" : "alreadyAsked";
    }
    case "people": {
      const { CODEFOX_AUTH_ORIGIN: baseUrl, CODEFOX_AUTH_FEED_SECRET: secret } = env();
      if (!baseUrl || !secret || enforcementMode() === "off") return "refresh";
      // A diagnostic must never advance the live authorization cursor.
      const feed = createAccessFeedClient({ baseUrl, secret, app: "growth", store: memoryFeedStore(), pageSize: 1, maxPagesPerPoll: 1 });
      const answer = await feed.poll();
      return answer.ok ? "answered" : /^feed returned (401|403):/.test(answer.error) ? "failed" : "incomplete";
    }
    case "ai":
      // The gateway status was already refreshed when enumerating the checks.
      return "refresh";
    default:
      // A tracked site speaks first. Cape's call lookup needs a real call, and its list operation writes.
      return "refresh";
  }
}

/** Claimed in the database before any provider reads, so concurrent presses on other servers count too. */
async function claim(db: Db, by: User, key: string) {
  return db.transaction(async (tx) => {
    const claimed = await tx.insert(homeChecks).values({ id: key, startedAt: sql`now()` }).onConflictDoUpdate({
      target: homeChecks.id, set: { startedAt: sql`now()` },
      setWhere: sql`home_checks.started_at IS NULL OR home_checks.started_at <= now() - interval '1 minute'`,
    }).returning({ id: homeChecks.id });
    if (!claimed.length) return false;
    if (key === "all") await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "home.connections_checked" });
    return true;
  });
}

async function remember(db: Db, id: string, outcome: Outcome, at: Date) {
  if (outcome === "refresh" || outcome === "alreadyAsked" || outcome === "waiting") return;
  if (outcome === "queued") {
    await db.insert(homeChecks).values({ id, askedAt: at }).onConflictDoUpdate({
      target: homeChecks.id, set: { askedAt: at },
      setWhere: sql`home_checks.asked_at IS NULL OR home_checks.asked_at < excluded.asked_at`,
    });
    return;
  }
  if (outcome === "incomplete") {
    await db.insert(homeChecks).values({ id, incompleteAt: at }).onConflictDoUpdate({
      target: homeChecks.id, set: { incompleteAt: at },
      setWhere: sql`home_checks.incomplete_at IS NULL OR home_checks.incomplete_at < excluded.incomplete_at`,
    });
    return;
  }
  // Native checks own their answers. A later one replaces only the attempt marker.
  const values = outcome === "recorded" ? { checkedAt: null, result: null } : { checkedAt: at, result: outcome };
  await db.insert(homeChecks).values({ id, ...values }).onConflictDoUpdate({
    target: homeChecks.id, set: { ...values, incompleteAt: null },
    setWhere: sql`greatest(home_checks.checked_at, home_checks.incomplete_at) IS NULL
      OR greatest(home_checks.checked_at, home_checks.incomplete_at) <= ${at.toISOString()}::timestamptz`,
  });
}

const cached = { cached: true, notice: "Checked within the last minute. Showing the last results." };

/** Home only. Never accept a client-supplied host, key or account. A mailbox requires its own explicit press. */
export async function checkConnections(db: Db, by: User, target: string) {
  if (by.kind !== "person" || !canManage(by)) return { error: `Ask a ${ROLE_COPY.admin.chip.toLowerCase()} to run these checks.` };
  if (target === "all" && !await claim(db, by, target)) return cached;
  const start = await startSteps(db, by, true, target);
  const items = [...start.shared, ...start.tracks.flatMap((t) => t.steps)];
  const outcomes = new Set<Outcome>();
  for (const step of items) {
    for (const { id, canCheck } of step.connections ?? []) {
      if (!id || canCheck === false) continue;
      const key = `${step.id}:${id}`;
      if (target !== "all" && target !== key) continue;
      if (step.id === "mailbox") {
        if (target !== key) continue;
        if (!await claim(db, by, key)) return cached;
      }
      const at = new Date();
      let outcome: Outcome;
      try {
        outcome = await check(db, by, step.id, id, target === "all");
      } catch {
        // An exception is not evidence of a refusal. Never keep provider exception text.
        outcome = "incomplete";
      }
      outcomes.add(outcome);
      await remember(db, step.id === "people" ? feedCheckId() : key, outcome, at);
    }
  }
  if (!outcomes.size && target !== "all") return { error: "This connection has changed. Refresh Home." };
  await recordStartProgress(db, by);
  if (outcomes.has("failed")) return { error: "A check failed. Review the connections below." };
  if (outcomes.has("queued")) return { notice: "A read is queued. Refresh Home shortly for the result." };
  if (outcomes.has("alreadyAsked")) return { notice: "A Fennec read was already requested this minute." };
  if (outcomes.has("waiting")) return { notice: "A read could not start yet. Check the source settings and try again later." };
  if (outcomes.has("incomplete")) return { notice: "A check could not finish. Showing the last results." };
  return { notice: "Showing the latest results." };
}
