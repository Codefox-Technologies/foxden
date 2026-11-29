import { NextResponse } from "next/server";
import { isVisibility } from "@codefox/shared/access";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { answerApply, answerAutoSwitch, readUpdatesStatus, releaseNotesUrl } from "@codefox/shared/updates/status";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { enabledServerFeatureIds } from "../features/registry.server";
import type { SessionCtx } from "./auth";
import { recordActivity } from "./activity";
import { adminGatewayConfigured, aiReady } from "./admin-llm";
import { adminSetupUrl, adminUsageUrl } from "./ai-error-messages";
import { activeAiProvider, aiConfigured } from "./anthropic";
import { autoUpdateEnabled, setAutoUpdate } from "./auto-update";
import { activeProvider } from "./bot";
import { bugReportConfigured } from "./bug-report";
import { crmDestination, scopedExportEnabled } from "./crm-notify";
import { dbConfigured, getMeeting, listRecentFailures } from "./db";
import {
  GLOSSARY_MAX_ENTRIES,
  GLOSSARY_NOTE_MAX,
  GLOSSARY_TERM_MAX,
  GLOSSARY_VARIANTS_MAX,
  validateGlossary,
} from "./glossary";
import { glossaryView } from "./glossary-review";
import { setGlossary } from "./glossary-store";
import { publish } from "./live";
import { meetingTerms } from "./meeting-terms";
import { listMembers } from "./members";
import { orgBotIdentity } from "./org-brand";
import { getOrgSettings, setOrgDefaultSharing } from "./org-settings";
import { installWideRefusal } from "./playground-limits";
import {
  getInviteesRecapPreference,
  getRecapPreference,
  recapAvailability,
  setInviteesRecapPreference,
  setRecapPreference,
} from "./recap-email";
import { domainOf, getOrgRecord, ORG_NAME_MAX, setOrgName } from "./tenancy";
import type { MeetingFailureCode } from "./types";
import { checkForUpdate } from "./updates";
import { requestUpdate, updaterConfigured, updaterStatus } from "./updater-client";
import { companyAdminUrl, companyNameNow, companyRenameRefusal } from "./workspace-profile";

/**
 * The settings routes' rules that are more than a lookup, moved out of the
 * route files so a settings page and the MCP tools (lib/mcp-workspace.ts) run
 * the same code, with the same refusals and the same activity-log writes. Each
 * takes the caller's session (and the request the route received) and answers
 * with the route's own response; the route only resolves the session.
 */

export const GLOSSARY_LIMITS = {
  entriesMax: GLOSSARY_MAX_ENTRIES,
  termMax: GLOSSARY_TERM_MAX,
  variantsMax: GLOSSARY_VARIANTS_MAX,
  noteMax: GLOSSARY_NOTE_MAX,
};
const limits = GLOSSARY_LIMITS;

type GlossaryView = Awaited<ReturnType<typeof glossaryView>>;

/**
 * The glossary extended with one meeting's own derived terms (lib/meeting-terms.ts:
 * the people on that meeting and the org's name, `source: "meeting"`, behind the
 * curated ones). Only a meeting the caller can open contributes; anything else
 * leaves the curated list alone, so a hidden meeting's roster never leaks.
 */
export async function withMeetingTerms(ctx: SessionCtx, view: GlossaryView, meetingId: string | null): Promise<GlossaryView> {
  if (!meetingId) return view;
  const m = await getMeeting(meetingId, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!m) return view;
  const org = await getOrgRecord(ctx.orgId).catch(() => null);
  const auto = meetingTerms(
    {
      title: m.title,
      participants: m.participants,
      invitedAttendees: m.invitedAttendees,
      speakerNames: m.speakerNames,
      detectedParticipants: m.detectedParticipants,
      orgName: org?.name ?? null,
    },
    view.entries,
  );
  // Derived terms carry zero stats, truthfully: nothing has counted
  // sightings for a list that was never stored.
  return {
    ...view,
    entries: [
      ...view.entries,
      ...auto
        .filter((e) => e.source === "meeting")
        .map((e) => ({ ...e, stats: { meetings: 0, hits: 0, lastSeenAt: null } })),
    ],
  };
}

/**
 * The organization's identity and its defaults, as Settings → Company reads
 * them: every member may read it. With Codefox Admin connected the name is
 * Admin's (`nameFromAdmin`).
 */
export async function organizationView(ctx: SessionCtx) {
  const members = await listMembers(ctx.orgId);
  const org = await getOrgRecord(ctx.orgId);
  const adminUrl = companyAdminUrl(ctx.orgId);
  return {
    orgId: ctx.orgId,
    name: await companyNameNow(ctx.orgId, org?.name ?? ""),
    nameFromAdmin: adminUrl ? { adminUrl } : null,
    domain: org?.domain ?? domainOf(ctx.email),
    memberCount: members.filter((m) => m.status === "active").length,
    ...(await getOrgSettings(ctx.orgId)),
    canEdit: ctx.role === "admin",
  };
}

/** Fennec's origin when the CRM webhook's own origin is Fennec's; null for any other receiver, or none. */
function crmPostsToFennec(): string | null {
  const fennec = originFor("fennec", process.env);
  const crm = crmDestination();
  if (!fennec || !crm) return null;
  try {
    return new URL(crm.url).origin === new URL(fennec).origin ? fennec : null;
  } catch {
    return null;
  }
}

/** Which integrations are wired up, so the UI can guide setup (GET /api/config). */
export async function integrationsView(orgId: string | undefined) {
  const provider = activeProvider();
  const [identity, notesReady] = await Promise.all([
    orgBotIdentity(orgId),
    aiConfigured() ? aiReady("best") : false,
  ]);
  return {
    botName: identity.botName,
    provider,
    bot: provider !== "simulated",
    ai: aiConfigured(),
    aiReady: notesReady,
    aiProvider: activeAiProvider(),
    adminGatewayConfigured: adminGatewayConfigured(),
    adminUsageUrl: adminGatewayConfigured() ? adminUsageUrl(process.env) : null,
    adminSetupUrl: adminGatewayConfigured() ? adminSetupUrl(process.env) : null,
    db: dbConfigured(),
    bugReports: bugReportConfigured(),
    fennecOrigin: crmPostsToFennec(),
    crmScoped: scopedExportEnabled(),
    features: enabledServerFeatureIds(),
  };
}

/**
 * Settings → Updates: who may ask. Admin-only, as the fleet and config routes:
 * it exposes and drives the install's own upgrade path, an operator concern.
 * Null to proceed.
 */
function updatesRefusal(ctx: SessionCtx): Response | null {
  if (ctx.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  // The playground (lib/playground.ts): a workspace admin is not the box's.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  return null;
}

/** The version this install runs, whether a newer one is out, and the updater's state. */
export async function updatesStatusRoute(ctx: SessionCtx): Promise<Response> {
  const refused = updatesRefusal(ctx);
  if (refused) return refused;
  return NextResponse.json(
    await readUpdatesStatus({
      stamp: readBuildStamp(process.env),
      check: () => checkForUpdate(),
      configured: updaterConfigured(),
      journal: () => updaterStatus(),
      ownAuto: autoUpdateEnabled(),
      notesUrl: releaseNotesUrl(process.env),
    }),
  );
}

/** Apply the release the check offered: `{ tag }`. */
export async function applyUpdateRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  const refused = updatesRefusal(ctx);
  if (refused) return refused;
  const body = await req.json().then(
    (parsed) => (parsed && typeof parsed === "object" ? parsed : {}),
    () => undefined,
  );
  const a = await answerApply({
    body,
    configured: updaterConfigured(),
    check: () => checkForUpdate(),
    request: (tag) => requestUpdate(tag),
  });
  if (a.status < 300) await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "update.applied", subjectType: "server", subjectId: null });
  return NextResponse.json(a.body, { status: a.status });
}

/** Turn automatic updates on or off: `{ autoUpdate: boolean }`. */
export async function autoUpdateRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  const refused = updatesRefusal(ctx);
  if (refused) return refused;
  const a = await answerAutoSwitch({
    body: await req.json().catch(() => null),
    configured: updaterConfigured(),
    set: setAutoUpdate,
  });
  if (a.status < 300) await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "update.auto_changed", subjectType: "server", subjectId: null });
  return NextResponse.json(a.body, { status: a.status });
}

/**
 * The caller's recap switches, both about meetings they OWN (lib/recap-email.ts):
 * `enabled` sends the owner their own recap, `invitees` also sends it to the
 * workspace members they invited. An invitee has no switch: the owner decides.
 * Personal: every member reads and writes only their own, and there is no
 * admin override in either direction.
 *
 * `available: false` (no mail transport, or no database to hold the
 * once-only ledger) reports `enabled: false` and refuses a write, so the
 * switch can never claim to be on while nothing would be sent.
 */
export async function recapEmailRoute(ctx: SessionCtx): Promise<Response> {
  const availability = recapAvailability();
  const enabled = availability.available ? await getRecapPreference(ctx.userId) : false;
  const invitees = availability.available ? await getInviteesRecapPreference(ctx.userId) : false;
  return NextResponse.json({ ...availability, enabled, invitees });
}

export async function setRecapEmailRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  const availability = recapAvailability();
  if (!availability.available) {
    return NextResponse.json(
      { error: "Recap emails are not available on this install", ...availability },
      { status: 409 },
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { enabled, invitees } = (body ?? {}) as { enabled?: unknown; invitees?: unknown };
  if (enabled === undefined && invitees === undefined) {
    return NextResponse.json({ error: "Send { enabled } and/or { invitees }, each true | false" }, { status: 400 });
  }
  for (const v of [enabled, invitees]) {
    if (v !== undefined && typeof v !== "boolean") {
      return NextResponse.json({ error: "Send { enabled } and/or { invitees }, each true | false" }, { status: 400 });
    }
  }
  if (enabled !== undefined && !(await setRecapPreference(ctx.userId, enabled as boolean))) {
    return NextResponse.json({ error: "No account to save this on" }, { status: 404 });
  }
  if (invitees !== undefined && !(await setInviteesRecapPreference(ctx.userId, invitees as boolean))) {
    return NextResponse.json({ error: "No account to save this on" }, { status: 404 });
  }
  return NextResponse.json({
    ...availability,
    enabled: await getRecapPreference(ctx.userId),
    invitees: await getInviteesRecapPreference(ctx.userId),
  });
}

/** Replace the whole list: `{ entries: [{ term, soundsLike?, note? }] }`. An empty list clears it. */
export async function setGlossaryRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only a manager can change the glossary." },
      { status: 403 },
    );
  }
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    /* falls through to the 400 */
  }
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>).entries : undefined;
  const result = validateGlossary(raw);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  await setGlossary(ctx.orgId, result.value, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "glossary.changed", subjectType: "organization", subjectId: ctx.orgId });
  publish(ctx.orgId, { topic: "glossary" });
  return NextResponse.json({ ...(await glossaryView(ctx.orgId, true)), canEdit: true, limits });
}

/**
 * The failure report: the org's most recent failed meetings, and how many of
 * each cause they were.
 *
 * This exists so that "one meeting in six fails" can be decomposed
 * without shell access to the box. The same numbers are available to a human
 * with the database through a query; this is the same
 * read for a human without one.
 *
 * Admin-only and org-scoped, for the reason the fleet endpoint next door gives:
 * it is the install's operational state, not a member's concern.
 */
export async function failuresRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  }
  const requested = Number(new URL(req.url).searchParams.get("limit"));
  const failures = await listRecentFailures(
    ctx.orgId,
    Number.isFinite(requested) && requested > 0 ? requested : 50,
  );
  // Counted over exactly the rows returned — the question is "what were the
  // last N failures", not "what has ever gone wrong". `null` is the pre-
  // taxonomy bucket and is reported under its own key rather than folded into
  // "unknown", which means something different (the bot failed and could not
  // say why).
  const byCode: Record<string, number> = {};
  for (const f of failures) {
    const key: MeetingFailureCode | "unrecorded" = f.code ?? "unrecorded";
    byCode[key] = (byCode[key] ?? 0) + 1;
  }
  return NextResponse.json({ total: failures.length, byCode, failures });
}

export async function patchOrganizationRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (ctx.role !== "admin") {
    return NextResponse.json(
      { error: "Only a manager can change these defaults." },
      { status: 403 },
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* falls through */
  }
  if (body.name !== undefined) {
    // Refused before anything is written, so a patch that also carries a
    // sharing default changes nothing.
    const fromAdmin = companyRenameRefusal(ctx.orgId);
    if (fromAdmin) return NextResponse.json({ error: fromAdmin }, { status: 403 });
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > ORG_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) {
      return NextResponse.json(
        { error: `Name must be one line of 1–${ORG_NAME_MAX} characters` },
        { status: 400 },
      );
    }
    await setOrgName(ctx.orgId, name);
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "company.renamed", subjectType: "organization", subjectId: ctx.orgId });
    if (body.defaultSharing === undefined) return NextResponse.json({ name, canEdit: true });
  }
  if (!isVisibility(body.defaultSharing)) {
    return NextResponse.json({ error: "Unknown sharing level" }, { status: 400 });
  }
  const saved = await setOrgDefaultSharing(ctx.orgId, body.defaultSharing, ctx.email);
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "company.default_sharing_changed", subjectType: "organization", subjectId: ctx.orgId });
  return NextResponse.json({ ...saved, canEdit: true });
}
