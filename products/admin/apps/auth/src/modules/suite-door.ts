import { originFor } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { SUITE_EVENT_SUBSCRIBERS, subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { SUITE_EVENT_PRODUCTS, validateSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { answers, refuse, suiteDoor } from "@codefox/shared/suite/door.ts";
import * as m from "@codefox/shared/suite/to-admin-messages.ts";
import { env, feedSecretsFor } from "@/config/env";
import { db } from "@/db/client";
import { readFeed } from "@/modules/feed/service";
import { GrantRefused, linkAppIdentity } from "@/modules/grants/service";
import { findBySsoSubject, getIdentity } from "@/modules/identities/service";
import { ingestEvents, readDirectives } from "@/modules/mcp-events/service";
import { peopleForApp } from "@/modules/profile/service";
import { ingestSuiteEvents, setAppSubscription } from "@/modules/suite-events/service";
import { mintAsk } from "@/modules/suite-read/auth";
import { mintReaderTokens } from "@/modules/suite-read/mint";
import { readWorkspaceProfile } from "@/modules/workspace-profile/service";

const said = (error: string, status: number, message: string) => Response.json({ error, message }, { status });
const toolsOff = () => (env().MCP_DISABLED ? refuse("mcp_disabled", 503) : null);

/** An app links only its own users: `app` is the one whose secret signed. */
async function link(app: AppId, ask: m.PersonLinkAsk): Promise<unknown> {
  const identity = "identityId" in ask ? await getIdentity(db, ask.identityId) : await findBySsoSubject(db, ask.provider, ask.subject);
  if (!identity) return refuse("identityId" in ask ? "unknown_identity" : "unknown_subject", 404);
  try {
    return { identityId: identity.id, ...(await linkAppIdentity(db, { identityId: identity.id, app, externalUserId: ask.externalUserId })) };
  } catch (error) {
    if (error instanceof GrantRefused) return said(error.code, 409, error.message);
    throw error;
  }
}

/** An app proves itself with its own feed secret, and is answered about itself alone. */
export const door = suiteDoor({
  app: "management",
  secretOf: feedSecretsFor,
  maxBytes: 2_000_000,
  answers: [
    answers(m.accessChanges, ({ since, limit }, app) => readFeed(db, { app, since, kinds: ["granted", "revoked"], limit })),
    answers(m.workspaceRead, async () => (await readWorkspaceProfile(db)) ?? refuse("no_workspace", 404)),
    answers(m.peopleRead, (_ask, app) => peopleForApp(db, app)),
    answers(m.personLink, (ask, app) => link(app, ask)),
    answers(m.eventsTell, ({ events }, app) => {
      if (events.some((e) => SUITE_EVENT_PRODUCTS[e.product] !== app)) return refuse("wrong_app", 403);
      // Refused whole, so the app keeps its rows and not a partial success it cannot reconcile.
      for (const event of events) {
        const checked = validateSuiteEvent(event);
        if (!checked.ok) return said("bad_event", 400, `event ${event.id}: ${checked.error}`);
      }
      return ingestSuiteEvents(db, events);
    }),
    answers(m.eventsFollow, ({ app, types }, from, secret) => {
      if (app !== from) return refuse("wrong_app", 403);
      const origin = originFor(app, env() as unknown as Record<string, string | undefined>);
      if (!origin) return refuse("no_origin", 409);
      return setAppSubscription(db, { app, types, url: `${origin}${SUITE_EVENT_SUBSCRIBERS[app].path}`, deliverySecret: subscriberDeliverySecret(secret) });
    }),
    answers(m.toolCallsTell, ({ events }, app) => {
      const off = toolsOff();
      if (off) return off;
      if (events.some((e) => e.app !== app)) return refuse("wrong_app", 403);
      const wrong = events.find((e) => new Date(e.finishedAt).getTime() < new Date(e.startedAt).getTime());
      return wrong ? said("time_order", 400, `finishedAt < startedAt on event ${wrong.requestId}`) : ingestEvents(db, events);
    }),
    answers(m.toolSwitches, async ({ since }, app) => {
      const off = toolsOff();
      if (off) return off;
      const directives = await readDirectives(db, app, since);
      return { v: MCP_EVENT_VERSION, directives, nextCursor: directives.at(-1)?.cursor ?? since };
    }),
    answers(m.readTokensMint, async (body, app) => {
      const ask = mintAsk(app, body);
      return ask.ok ? mintReaderTokens(db, ask.requester, ask.request) : refuse(ask.error, ask.status);
    }),
  ],
});
