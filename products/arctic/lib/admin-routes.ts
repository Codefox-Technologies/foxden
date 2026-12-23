// Arctic checks the registry for its own updates, and its suite-links route offers Admin only to an Owner, so
// that route stays Arctic's.
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access";
import { adminFeed } from "@/lib/admin-feed";
import { dbConfigured, getDb } from "@/lib/db";
import { externalDirectory } from "@/lib/directory";
import { inbox, inboxConn } from "@/lib/notifications";
import { peopleManagedBy } from "@/lib/people-from-admin";
import { meetingsToday, tickActionItem } from "@/lib/today";
import { NextResponse } from "next/server";
import { isRole } from "@codefox/shared/access";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { releaseNotesUrl } from "@codefox/shared/updates/status";
import { activitySince } from "@/lib/activity";
import { autoUpdateEnabled } from "@/lib/auto-update";
import { InvitationRefused } from "@/lib/email-domains";
import { handOver, holdingsOf } from "@/lib/hand-over";
import { receiveMemberInvitation } from "@/lib/members";
import { readOutsideShares, stopOutsideShare } from "@/lib/outside-shares";
import { playgroundOn } from "@/lib/playground";
import { domainOf, ensureOrg, OrgDomainMismatch, orgIdForEmailDomain } from "@/lib/tenancy";
import { requestRestart, requestUpdate, updaterConfigured, updaterStatus } from "@/lib/updater-client";
import { checkForUpdate } from "@/lib/updates";
import { peers } from "@/lib/suite-door";

export const adminRoutes = chassisAdminRoutes("recall", {
  secret: () => adminFeed()?.secret ?? null,
  inbox: () => ({ inbox, conn: inboxConn }),
  today: meetingsToday,
  todayDone: tickActionItem,
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: async () => {
      const db = getDb();
      return db ? await db<{ id: string; role: string }[]>`select id, role from users` : null;
    },
    roleFor: (user) => (user.role === "admin" ? "admin" : "member"),
    peopleManagedBy: peopleManagedBy(),
    // Paired with Admin, who is in comes from Admin's directory and only levels stay here.
    ...(externalDirectory() ? { membershipManagedBy: "admin" as const } : {}),
    env: process.env,
    feedSecret: adminFeed()?.secret,
  }),
  activity: activitySince,
  updater: () => ({
    inputs: {
      stamp: readBuildStamp(process.env),
      check: () => checkForUpdate(),
      configured: updaterConfigured(),
      journal: () => updaterStatus(),
      ownAuto: autoUpdateEnabled(),
      notesUrl: releaseNotesUrl(process.env),
    },
    request: (tag) => requestUpdate(tag),
    restart: (tag) => requestRestart(tag),
  }),
  members: async ({ email, role, name, kind }) => {
    if (!isRole(role)) return { error: "bad_body" };
    // The org sign-in will put them in: `upsertOrgAndUser` claims an invitation from exactly this org. An agent's
    // row is made now, so its org must exist now; a person's org is made by their first sign-in.
    try {
      const orgId = kind === "agent" ? await ensureOrg(domainOf(email)) : orgIdForEmailDomain(domainOf(email));
      return await receiveMemberInvitation({ orgId, email, role, name, kind });
    } catch (e) {
      // A box not signing in through Codefox Auth, where every door would refuse this invitation.
      if (e instanceof InvitationRefused) return NextResponse.json({ error: e.message, code: e.code }, { status: 422 });
      // The address's org id already belongs to another domain: the refusal sign-in gives, instead of a 500.
      if (e instanceof OrgDomainMismatch) return NextResponse.json({ error: e.message, code: "org_domain_mismatch" }, { status: 422 });
      throw e;
    }
  },
  // Without a database there is nowhere to keep an invitation. The playground takes no second person into a
  // workspace, Admin's invitations included.
  without: (part) => !dbConfigured() || (part === "members" && (!accessFeedConfigured() || playgroundOn())),
  handOver: { holdings: holdingsOf, handOver },
  outsideShares: { read: readOutsideShares, stop: stopOutsideShare },
  peers,
});
