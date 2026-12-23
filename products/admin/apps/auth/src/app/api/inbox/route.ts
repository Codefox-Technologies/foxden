import { readPreferencesChange } from "@codefox/shared/notifications/email.ts";
import { applySuitePreferences, suiteFeed, suitePreferences, suiteSettle } from "@/modules/suite-inbox/service";
import { answer, preflight, readIds, whoAsks } from "@/modules/suite-inbox/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Act = (request: Request, identityId: string) => Promise<unknown>;

/** The person is Admin's session, never a parameter; an `act` that answers null did not understand the body. */
const route = (act: Act) => async (request: Request): Promise<Response> => {
  const who = await whoAsks(request);
  if (who instanceof Response) return who;
  const body = await act(request, who.identityId);
  return body === null ? answer(request, { error: "bad_request" }, 400) : answer(request, body);
};

/** The person's notices from every product, newest first (`?unread=1`, `?limit`, `?before=<at>,<id>`), or `?preferences=1`: their choices. */
export const GET = route(async (request, identityId) => {
  const q = new URL(request.url).searchParams;
  if (q.has("preferences")) return suitePreferences(identityId);
  const [createdAt, id] = (q.get("before") ?? "").split(",");
  return suiteFeed(identityId, {
    limit: Number(q.get("limit")) || undefined,
    unreadOnly: q.get("unread") === "1",
    before: createdAt && id && !Number.isNaN(Date.parse(createdAt)) ? { createdAt, id } : null,
  });
});

/** Marks `{ ids }`, or every notice, read in the product that holds each. */
export const POST = route(async (request, identityId) => {
  const ids = await readIds(request);
  return ids === null ? null : { read: await suiteSettle(identityId, "read", ids) };
});

/** A change of choices, each topic's half sent to the product that owns it. */
export const PATCH = route(async (request, identityId) => {
  const change = readPreferencesChange(await request.json().catch(() => null), await suitePreferences(identityId));
  if (!change) return null;
  await applySuitePreferences(identityId, change);
  return suitePreferences(identityId);
});

/** Clears `{ ids }`, or every notice, in the product that holds each. */
export const DELETE = route(async (request, identityId) => {
  const ids = await readIds(request);
  return ids === null ? null : { cleared: await suiteSettle(identityId, "clear", ids) };
});

export const OPTIONS = preflight;
