import { Suspense } from "react";
import { PersonHueSurface } from "@brand/react/PersonHueSurface";
import { requireUser } from "@/lib/session";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { aiReady } from "@/modules/llm/client";
import { listOpenTasks } from "@/modules/tasks/service";
import { listSavedViews } from "@/modules/saved-views/service";
import { listFavourites } from "@/modules/favourites/service";
import { sidebarLayoutFor } from "@/modules/settings/sidebar-layout";
import { accountFace } from "@/modules/access/workspace-profile";
import { overviewLayoutFor } from "@/modules/settings/overview-layout";
import { RECORD_OBJECTS, layoutFor } from "@/modules/settings/record-cards";
import { ownRecordLayout } from "@/modules/settings/record-layout";
import { recordLoadingPlan } from "@/components/record/layout";
import { WorkspaceLayoutsProvider, type WorkspaceLayouts } from "@/components/workspace-layouts";
import { RecordWordsProvider } from "@/components/record-words";
import { Sidebar } from "@/components/sidebar";
import { FavouritesProvider } from "@/components/favourites";
import { RegionsProvider } from "@/components/region-field";
import { optionList } from "@/modules/settings/option-lists";
import { PushSetup } from "@/components/push-setup";
import { Toaster } from "@brand/react/Toaster";
import { UpdateBanner } from "@brand/react/Updates";
import { SequencesEndedBanner } from "@/components/sequences-ended-banner";
import { sequencesNotice } from "@/modules/sequences/ended";
import { NavProgress } from "@/components/nav-progress";
import { HashTarget } from "@/components/hash-target";
import { getTranslations } from "next-intl/server";
import { contactSource } from "@/db/schema";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { newLeadAlertsFor } from "@/modules/notifications/service";
import { renameLead } from "@/modules/leads/noun";
import type { AlertsSetup } from "@/components/alerts-button";

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  // Asked beside the session and settings, not after them. The assistant's button is drawn only while
  // Admin's gateway would serve the `best` tier.
  const [user, settings, assistant] = await Promise.all([requireUser(), getSettings(db), aiReady("best")]);
  const { pagesOff } = settings;
  // From the same function as Overview's "Overdue", so the two never disagree.
  const [overdueTasks, views, layout, overview, favourites, ownLayouts, myAlerts, tc, regions, face, sequencesEnded] = await Promise.all([
    pagesOff.includes("tasks") ? 0 : listOpenTasks(db, { ownerId: user.id, limit: 0 }).then((r) => r.overdue),
    listSavedViews(db, user).then((all) => all.filter((v) => v.pinned).map(({ list, name, href }) => ({ list, name, href }))),
    sidebarLayoutFor(db, user.id),
    // Read here, once per request, so a loading screen never queries.
    overviewLayoutFor(db, user.id, settings),
    listFavourites(db, user.id),
    ownRecordLayout(db, user.id),
    newLeadAlertsFor(db, user.id),
    getTranslations("common"),
    optionList(db, "region"),
    accountFace({ email: user.email, name: user.name }),
    // A manager's notice that the sequences ended, until one of them has read it.
    user.role === "admin" ? sequencesNotice(db) : null,
  ]);
  const admin = user.role === "admin";
  const alerts: AlertsSetup | undefined = features.push()
    ? {
        mine: myAlerts.newLeads,
        team: myAlerts.team,
        admin,
        lead: renameLead("lead", settings.leadNoun),
        title: renameLead("New lead alerts", settings.leadNoun),
        ...(admin
          ? {
              sources: { options: contactSource.enumValues.map((value) => ({ value, label: tc(`sourceChannels.${value}`) })), checked: settings.newLeadAlertSources },
              partners: features.module("partners"),
            }
          : {}),
      }
    : undefined;
  const layouts: WorkspaceLayouts = {
    record: Object.fromEntries(
      RECORD_OBJECTS.map((object) => [object, recordLoadingPlan(layoutFor(settings.recordLayout, ownLayouts, object))]),
    ) as WorkspaceLayouts["record"],
    overview: overview.layout,
  };

  return (
    // `fx-shell` / `fx-shell-main` own the one breakpoint (900px). The top padding is split on it too: below
    // it `fx-shell-main` already reserves 56px for the mobile bar. A list page's `fit-view` is the viewport
    // less exactly the 16px above and below (globals.css).
    <RecordWordsProvider nouns={{ leadNoun: settings.leadNoun, opportunityNoun: settings.opportunityNoun, partnerNoun: settings.partnerNoun }}>
    <div className="fx-shell">
      <Suspense fallback={null}>
        <NavProgress />
      </Suspense>
      <HashTarget />
      <Sidebar
        user={user}
        bugReports={features.bugReports()}
        modules={features.enabledModules()}
        pagesOff={pagesOff}
        assistant={assistant}
        overdueTasks={overdueTasks}
        views={views}
        layout={layout}
        favourites={favourites}
        alerts={alerts}
        face={face}
        inbox={inboxSourceFromEnv(process.env, "/api/notifications")}
      />
      <main className="fx-shell-main">
        <div className="fennec-main px-4 pt-4 pb-8 sm:px-6 sm:pb-4">
          {sequencesEnded ? <SequencesEndedBanner notice={sequencesEnded} /> : null}
          <WorkspaceLayoutsProvider value={layouts}>
            <RegionsProvider value={{ items: regions, admin }}>
              {/* No two people on a page share a colour, whichever card draws them. */}
              <FavouritesProvider ids={favourites.map((f) => f.recordId)}><PersonHueSurface>{children}</PersonHueSurface></FavouritesProvider>
            </RegionsProvider>
          </WorkspaceLayoutsProvider>
        </div>
      </main>
      <PushSetup />
      <UpdateBanner product="fennec" app="fennec" />
      {/* Once, at the layout that outlives the palette's "Copied" confirmations. */}
      <Toaster />
    </div>
    </RecordWordsProvider>
  );
}
