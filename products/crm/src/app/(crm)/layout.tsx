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
import { Copilot } from "@/components/copilot/copilot";
import { copilotOn } from "@/modules/copilot/service";
import { NavProgress } from "@/components/nav-progress";
import { HashTarget } from "@/components/hash-target";
import { getTranslations } from "next-intl/server";
import { contactSource } from "@/db/schema";
import { newLeadAlertsFor } from "@/modules/notifications/service";
import { renameLead } from "@/modules/leads/noun";
import type { AlertsSetup } from "@/components/alerts-button";

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  // Asked beside the session and settings, not after them: the readiness check is
  // cached and shared, so the page's own check rides the same request.
  const [user, settings, copilotReady] = await Promise.all([
    requireUser(),
    getSettings(db),
    features.module("copilot") ? aiReady("best") : false,
  ]);
  const { pagesOff } = settings;
  // `copilotOn`'s switches, from the settings already loaded here, and drawn only while
  // Admin's gateway would serve its `best` tier: connected with no key in Admin answers
  // every turn with a 503.
  const copilot = copilotReady && (await copilotOn(db, settings));
  // The number beside Tasks: Overview's "Overdue" for the person signed in,
  // from the same function, so the two can never disagree.
  const [overdueTasks, views, layout, overview, favourites, ownLayouts, myAlerts, tc, regions, face] = await Promise.all([
    pagesOff.includes("tasks") ? 0 : listOpenTasks(db, { ownerId: user.id, limit: 0 }).then((r) => r.overdue),
    // Their pinned saved views, under each list in the rail (Corwin).
    listSavedViews(db, user).then((all) => all.filter((v) => v.pinned).map(({ list, name, href }) => ({ list, name, href }))),
    // Their own order and hidden pages (Corwin).
    sidebarLayoutFor(db, user.id),
    // What the skeletons draw (Corwin): read here, once per request
    // and not on each navigation, so a loading screen never queries.
    overviewLayoutFor(db, user.id, settings),
    // Their starred records, at the top of the rail (Corwin).
    listFavourites(db, user.id),
    // Their own record page layouts, which the skeletons follow too (Corwin).
    ownRecordLayout(db, user.id),
    // The new-lead alerts beside their name (Corwin: no longer a Settings form).
    newLeadAlertsFor(db, user.id),
    getTranslations("common"),
    // What every record form's region picker offers (PLAT-18, Corwin).
    optionList(db, "region"),
    // Their name and photo as Admin holds them, for the rail's account block.
    accountFace({ email: user.email, name: user.name }),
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
    // `fx-shell` / `fx-shell-main` own the one breakpoint (900px) at which the
    // rail appears and the mobile bar goes; the page's own padding sits inside.
    //
    // The gutter stops growing at `lg`. It used to climb to 64px a side by
    // `2xl`, which spends a wide monitor on margin — but nobody widens a
    // window to see more whitespace beside a lead table, and the one element
    // here that a long line would actually hurt (`fx-page-desc`) caps itself
    // at 68ch. Past `lg` the extra width goes to the columns.
    //
    // The top is split on the shell's own breakpoint rather than a Tailwind
    // one. Below 900px `fx-shell-main` already reserves 56px for the mobile
    // bar, and a flat `pt-8` on top of it put 88px of nothing above the title
    // on a phone — the emptiest screen in the app, on the smallest screen it
    // has.
    //
    // 16px above and below on a desktop (Dorian: too much space over
    // the header and under the tables); a list page's `fit-view` is the
    // viewport less exactly these two (globals.css).
    // The instance's words for its records reach the copy written in code, the
    // palette in the rail included (Corwin).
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
        copilot={copilot}
        overdueTasks={overdueTasks}
        views={views}
        layout={layout}
        favourites={favourites}
        alerts={alerts}
        face={face}
      />
      <main className="fx-shell-main">
        {/* `fennec-main` is the container a page's head band measures, so its
            wash reaches the main area's edges while its content stays on the
            page's column (globals.css). */}
        <div className="fennec-main px-4 pt-4 pb-8 sm:px-6 sm:pb-4">
          <WorkspaceLayoutsProvider value={layouts}>
            <RegionsProvider value={{ items: regions, admin }}>
              {/* The page is one surface for person colours: no two people on it share a colour
                  (den canon v9, 7.9), whichever card or row draws them. */}
              <FavouritesProvider ids={favourites.map((f) => f.recordId)}><PersonHueSurface>{children}</PersonHueSurface></FavouritesProvider>
            </RegionsProvider>
          </WorkspaceLayoutsProvider>
        </div>
      </main>
      <PushSetup />
      {/* Signed in by this point (requireUser above): the suite's once-per-build notice. */}
      <UpdateBanner product="fennec" app="fennec" />
      {/* Once, at the layout that outlives the palette's "Copied" confirmations. */}
      <Toaster placement="top" />
      {/* Here for the same reason: the chat and its open state outlive every
          navigation. Suspense because the panel reads the query string. */}
      {copilot ? (
        <Suspense fallback={null}>
          <Copilot userName={user.name} outboundAgents={features.outboundAgents()} />
        </Suspense>
      ) : null}
    </div>
    </RecordWordsProvider>
  );
}
