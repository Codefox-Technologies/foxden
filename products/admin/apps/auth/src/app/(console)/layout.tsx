import { loadStart } from "@/lib/start";
import { RouteProgress } from "@brand/react/RouteProgress";
import { Toaster } from "@brand/react/Toaster";
import { UpdateBanner } from "@brand/react/Updates";
import { ConsoleNav } from "@/components/console-nav";
import type { SearchEntry } from "@/components/console-keys";
import { bugReportDestination } from "@/config/env";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { servesCliReleases } from "@/modules/cli-artifacts/service";
import { controlConfig } from "@/modules/server-control/client";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { listIdentities } from "@/modules/identities/service";
import { getProfile } from "@/modules/profile/service";
import { activeHeadcount } from "@/lib/overview";

/**
 * The console shell: one nav, and a guard for the shell itself.
 *
 * `requireAdmin()` here guards what the layout draws, but it is NOT what protects a page: Next can skip a layout on a
 * request for a page's own payload (a forged `Next-Router-State-Tree` header), so every `page.tsx` in this group
 * calls `requireAdmin()` or `requireOwner()` itself, before any read (`app/console-pages-guard.test.ts` fails one
 * that does not). `validateSession` re-checks the identity's status, its org's status and its live `management`
 * grant on **every request**, so an admin revoked while their tab is open loses the console on their next
 * navigation rather than when their cookie eventually lapses.
 */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  // The playground's shared demo keeps the setup guide and the server's own pages' actions off for its visitor.
  const demo = isDemoVisitor(admin);

  // The ⌘K index and the nav counts come from the same two reads, in parallel
  // with each other and unconditionally — the search has to work on every page,
  // and a count that only appears on the page it counts is decoration.
  //
  // ponytail: whole index shipped to the browser on every console request.
  // `listIdentities` caps at 200 rows, so this is a few tens of kilobytes at
  // today's size. Move it behind a query endpoint when the estate outgrows one
  // page of results, not before — a debounced search route is three files and
  // a loading state to solve a problem nobody has yet.
  const [people, totals, start, profile] = await Promise.all([listIdentities(db), activeHeadcount(db), loadStart(admin.orgId), getProfile(db, admin.identityId)]);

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
    // `fx-shell` / `fx-shell-main` own the one breakpoint (900px) at which the
    // rail appears and the phone bar goes — the suite's, not Tailwind's lg.
    <div className="fx-shell">
      {/* The bar across the top while a page is on its way: every link answers at once, and the page on screen
          stays put until the next one is ready. */}
      <RouteProgress label="Opening page" />
      <ConsoleNav
        counts={counts}
        admin={{ email: admin.email, name: profile?.name ?? admin.name, orgName: admin.orgName, role: admin.role, image: profile?.photoUrl ?? null }}
        searchEntries={searchEntries}
        bugReports={bugReportDestination() !== null}
        release={readBuildStamp(process.env).release}
        serverActions={controlConfig() !== null && !demo}
        installCodes={servesCliReleases() && !demo}
        start={demo ? null : start?.map(({ id, label, href, done }) => ({ id, label, href, done })) ?? null}
      >{children}</ConsoleNav>
      {/* Where a row's ⋯ (`ConsoleRowActions`) reports what its action did. */}
      <Toaster />
      {/* The suite's update notice: once per new build per person. The guard above means the person is signed in
          whenever this draws. */}
      <UpdateBanner product="management" app="management" />
    </div>
  );
}
