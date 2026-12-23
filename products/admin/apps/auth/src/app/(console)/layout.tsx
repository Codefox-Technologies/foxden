import { loadStart } from "@/lib/start";
import { RouteProgress } from "@brand/react/RouteProgress";
import { Toaster } from "@brand/react/Toaster";
import { UpdateBanner } from "@brand/react/Updates";
import { ConsoleNav } from "@/components/console-nav";
import type { SearchEntry } from "@/components/console-keys";
import { bugReportDestination } from "@/config/env";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { controlConfig } from "@/modules/server-control/client";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { listIdentities } from "@/modules/identities/service";
import { getProfile } from "@/modules/profile/service";
import { dayPageFor } from "@/modules/today/service";
import { activeHeadcount } from "@/lib/overview";

/**
 * This guard covers only what the layout draws, NOT the pages: a forged `Next-Router-State-Tree` header makes
 * Next skip a layout. Every `page.tsx` in this group calls `requireAdmin()` or `requireOwner()` itself, before
 * any read.
 * `validateSession` re-checks the identity, its org and its live `management` grant on **every request**, so a
 * revoked admin loses the console on their next navigation.
 */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  // The demo's visitor never gets the setup guide or the server pages' actions.
  const demo = isDemoVisitor(admin);

  // Read unconditionally: the search and the counts have to work on every page. The whole index (id, name and
  // address only) goes to the browser; past a few hundred people it wants a query endpoint.
  const [people, totals, start, profile, dayPage] = await Promise.all([listIdentities(db), activeHeadcount(db), loadStart(admin.orgId), getProfile(db, admin.identityId), dayPageFor(db, admin.identityId)]);

  const searchEntries: SearchEntry[] = people.map((person) => ({
    id: person.id,
    label: person.name ?? person.email,
    sub: person.email,
  }));

  const counts = {
    // Active people only, agents apart: the same figure as Home's People and the head of the People table.
    "/people": totals.people,
  };

  return (
    // These classes own the one breakpoint (900px) between the rail and the phone bar, not Tailwind's lg.
    <div className="fx-shell">
      <RouteProgress label="Opening page" />
      <ConsoleNav
        counts={counts}
        dayPage={dayPage}
        admin={{ email: admin.email, name: profile?.name ?? admin.name, orgName: admin.orgName, role: admin.role, image: profile?.photoUrl ?? null }}
        searchEntries={searchEntries}
        bugReports={bugReportDestination() !== null}
        release={readBuildStamp(process.env).release}
        serverActions={controlConfig() !== null && !demo}
        start={demo ? null : start?.map(({ id, label, href, done }) => ({ id, label, href, done })) ?? null}
      >{children}</ConsoleNav>
      <Toaster />
      <UpdateBanner product="management" app="management" />
    </div>
  );
}
