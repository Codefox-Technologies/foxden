"use client";
import { answerWaitWords } from "@/lib/listening/inbox-words";
import { homeWaitingCount } from "@/lib/outward/words";
import { Suspense, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { levelChip } from "@codefox/shared/access/copy.ts";
import { SuiteKeys } from "@/packages/brand/react/CommandPalette";
import { TopBar, type BreadcrumbItem } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { ProductRail, type ProductRailGroup } from "@/packages/brand/react/ProductRail";
import { everywhere } from "@/packages/brand/react/shortcuts";
import { pagesWithoutLetters, REVIEW_KEYS } from "@/components/review/keys";
import { SuiteBell, type SuiteBellSource } from "@/packages/brand/react/SuiteBell";
import { Drawer } from "@/packages/brand/react/Dialog";
import { REVIEW_DRAWER_LABEL, reviewOpening } from "@/components/review/ReviewDialog";
import { ReviewLoading } from "@/components/review/ReviewLoading";
import { PlanNote } from "@/components/plans/PlanNote";
import { waitingWords } from "@/lib/outward/words";
import { HEAD } from "@/lib/brand/head";
import { settingsCrumb } from "@/lib/settings/pages";
import { aboutFor, docsFor } from "./help";
import { opensAtOnce } from "./loading-shapes";
import { recallCounts } from "./PageHead";
import { PageFrameProvider } from "./page-frame";
import { areaCrumbs, isEditor, railGroups, railPages, sectionFor, tabsFor } from "./rail";

/**
 * Growth's operator shell (den canon v9, 4.1): the suite's `ProductRail` as every den product draws it (the lockup
 * and the app switcher, the palette button, the bell in the rail head and the phone bar, Report a bug and Help in
 * the foot, the account block), the top bar's trail, and the suite keys. What is Growth's is its pages, in the ten
 * rows `./rail.ts` lays out (Home, Calendar, Results; Make; Audience; Settings at the foot); its lockup and head (SWIFT
 * GROWTH, the swift fox) are the registry's, drawn by `ProductRail` as every den product's are. A page with a head (`PageHead`) draws the trail
 * in its eyebrow and its row's section links under its title, from what the shell hands it (`./page-frame.tsx`); the
 * top bar is drawn only above a page without one (an editor).
 */

/** The trail above a page: its group and its own name, from the address: an area's trail first, then release 1's. */
function crumbsFor(pathname: string, screen: string | null): BreadcrumbItem[] {
  const area = areaCrumbs(pathname);
  if (area) return area;
  if (/^\/settings\/connections\/[^/]+$/.test(pathname)) return [{ label: "Settings", href: "/settings/sending" }, { label: settingsCrumb("connections")!, href: "/settings/connections" }, { label: "Destination" }];
  const section = /^\/settings\/([a-z-]+)/.exec(pathname)?.[1];
  if (section) {
    return [{ label: "Settings", href: "/settings/sending" }, { label: settingsCrumb(section) ?? "Settings" }];
  }
  if (pathname.startsWith("/contacts/imports/")) return [{ label: "Contacts", href: "/contacts" }, { label: "Import" }];
  if (/^\/contacts\/[^/]+$/.test(pathname)) return [{ label: "Contacts", href: "/contacts" }, { label: "Contact" }];
  if (/^\/forms\/[^/]+$/.test(pathname)) return [{ label: "Forms", href: "/forms" }, { label: "Form" }];
  if (/^\/templates\/[^/]+$/.test(pathname)) return [{ label: "Templates", href: "/templates" }, { label: "Template" }];
  const campaign = /^\/campaigns\/([^/]+)(?:\/(write))?$/.exec(pathname);
  if (campaign) {
    return campaign[2]
      ? [{ label: "Emails", href: "/campaigns" }, { label: "Email", href: `/campaigns/${campaign[1]}` }, { label: "Write" }]
      : [{ label: "Emails", href: "/campaigns" }, { label: "Email" }];
  }
  if (/^\/segments\/[^/]+$/.test(pathname)) return [{ label: "Segments", href: "/segments" }, { label: pathname.endsWith("/new") ? "New segment" : "Segment" }];
  return [{ label: screen ?? HEAD.place }];
}

/**
 * A link to this same page with other filters (a month's arrows, Today, a period, a page of a list): the router reads
 * the page again without a new shape, so the link itself says it was pressed (`app/globals.css`) until the address
 * has its new filters (`SamePageSettles`), or for ten seconds at most.
 */
function pressedSame(link: HTMLAnchorElement) {
  for (const other of document.querySelectorAll("[data-growth-pressed]")) other.removeAttribute("data-growth-pressed");
  link.setAttribute("data-growth-pressed", "");
  setTimeout(() => link.removeAttribute("data-growth-pressed"), 10_000);
}

/** Clears the pressed look of a same-page link once the address's filters have changed. */
function SamePageSettles() {
  const search = useSearchParams().toString();
  const here = usePathname();
  useEffect(() => {
    for (const link of document.querySelectorAll("[data-growth-pressed]")) link.removeAttribute("data-growth-pressed");
  }, [search, here]);
  return null;
}

/** The rail's figures: what waits (and how much for this person), and the people; null where it could not be read. */
export interface RailCounts {
  waiting: { waiting: number; decide: number } | null;
  contacts: number | null;
  inbox: number;
}

export function GrowthShell({ user, face, bugReports, inboxSource, counts: counting, children }: {
  user: { email: string; name: string; role: string };
  /** The rail's figures, on their way: the menu is drawn without them, and each takes its place when it is read. */
  counts?: Promise<RailCounts>;
  /** Their name, photo and profile link as Foxden Admin holds them (`accountFace`); their own name while alone. */
  face: AccountFace;
  /** True when this install is wired to Pulse's intake (`bugReportDestination`): a button that 503s is worse than none. */
  bugReports: boolean;
  /** Where the bell reads: the suite's inbox in Foxden Admin while connected, else Growth's own (`inboxSourceFromEnv`). */
  inboxSource: SuiteBellSource;
  children: ReactNode;
}) {
  const here = usePathname();
  const router = useRouter();
  // The page asked for by any press of a link to another page of the app, until the router moves: the shell is drawn as
  // on it at once (its row lit, its head, its shape), so a press never waits for the server to show. A review asked for
  // opens its drawer at once, over the page. Both are given up after ten seconds, or on Back.
  const [asked, setAsked] = useState<{ from: string; to: string; review?: boolean } | null>(null);
  const opening = asked?.from === here && !asked.review;
  const reviewAsked = asked?.from === here && asked.review === true;
  const pathname = opening ? asked.to : here;
  const open = (href: string) => {
    const to = opensAtOnce(href, here);
    setAsked(to ? { from: here, to } : null);
  };
  useEffect(() => {
    if (!asked) return;
    const giveUp = () => setAsked(null);
    const late = setTimeout(giveUp, 10_000);
    window.addEventListener("popstate", giveUp);
    return () => {
      clearTimeout(late);
      window.removeEventListener("popstate", giveUp);
    };
  }, [asked]);
  useEffect(() => {
    if (!reviewAsked) reviewOpening.drawnAt = 0;
  }, [reviewAsked]);
  const press = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]");
    const href = link?.getAttribute("href");
    if (!link || !href?.startsWith("/") || href.startsWith("//") || link.target || link.hasAttribute("download")) return;
    if (href.startsWith("/review/") && !here.startsWith("/review/") && !isEditor(here)) {
      // The drawer is drawn on the press; the row is given the focus back when it closes (`ReviewDialog`).
      reviewOpening.opener = link;
      reviewOpening.drawnAt = Date.now();
      setAsked({ from: here, to: href, review: true });
      return;
    }
    const target = new URL(href, window.location.href);
    if (target.pathname === window.location.pathname) {
      // Only its #part differs: the browser scrolls, nothing loads.
      if (target.search !== window.location.search) pressedSame(link);
      return;
    }
    open(href);
  };
  // Closing the drawer drawn on the press stays on this page: the move to the review is replaced by the page itself.
  const keepPage = () => {
    setAsked(null);
    router.replace(`${window.location.pathname}${window.location.search}`, { scroll: false });
  };
  // A notice about a part of the page already on screen (a post's #notes): the router moves there without a word to the
  // page, so the browser does it, and the part hears its name (`hashchange`), also when the address says it already.
  const openNotice = (href: string) => {
    const [path, part] = href.split("#");
    if (!part || path !== window.location.pathname) return router.push(href);
    router.refresh();
    if (window.location.hash === `#${part}`) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else window.location.hash = part;
  };
  useEffect(recallCounts, []);
  const [helpOpen, setHelpOpen] = useState(false);
  // The sheet's chord is labelled for this machine, after hydration so the server's first paint agrees.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);

  const [counts, setCounts] = useState<RailCounts | null>(null);
  useEffect(() => {
    let current = true;
    void counting?.then((read) => current && setCounts(read), () => {});
    return () => {
      current = false;
    };
  }, [counting]);

  // As Home's sentence says it first: only what waits for this person.
  const waiting = homeWaitingCount(counts?.waiting);
  const waitingLabel = waitingWords(true).toLowerCase();
  const contacts = counts?.contacts ?? null;
  // Listening's: open inbox items given to this person or to nobody, and each area queue's in the Inbox (`inboxOpenForViewer`).
  const inbox = counts?.inbox ?? 0;
  const groups = useMemo<ProductRailGroup[]>(
    () =>
      railGroups(pathname).map((g) => ({
        ...g,
        items: g.items.map((row) =>
          row.href === "/" && waiting > 0
            ? { ...row, badge: <span className="growth-rail-count" title={`${waiting} ${waitingLabel}`}>{waiting}<span className="fx-sr-only"> {waitingLabel}</span></span> }
            : row.href === "/inbox" && inbox > 0
              ? { ...row, badge: <span className="growth-rail-count">{inbox}<span className="fx-sr-only"> {answerWaitWords(inbox)}</span></span> }
              : row.href === "/contacts" && contacts !== null
                ? { ...row, badge: <span>{contacts.toLocaleString("en-GB")}<span className="fx-sr-only"> people</span></span> }
                : row,
        ),
      })),
    [pathname, waiting, waitingLabel, contacts, inbox],
  );
  const rows = groups.flatMap((group) => group.items);
  const letters = useMemo(() => goToLetters(rows), [rows]);
  const shortcuts = useMemo(() => [everywhere(letters, { mac }), pagesWithoutLetters(mac), REVIEW_KEYS], [letters, mac]);
  const screen = rows.find((row) => row.active) ?? null;
  // The palette offers every list page by name: the rows (with their keys), then the tabs under them.
  const pages = useMemo(() => railPages(pathname), [pathname]);

  const crumbs = crumbsFor(pathname, screen?.label ?? null);
  const frame = useMemo(
    () => ({ crumbs, tabs: tabsFor(pathname), section: sectionFor(pathname)?.row.label ?? null, pathname, opening }),
    // crumbs is derived from pathname alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pathname, opening],
  );

  return (
    <div className="fx-shell growth-shell" onClickCapture={press}>
      <ProductRail
        app="growth"
        home="/"
        skipTo="#growth-content"
        groups={groups}
        // Ten rows fit a laptop's window; on a short one the nav says it scrolls.
        fadeEdges
        // An editor's page folds the rail to its icons, with its own remembered toggle.
        fold={isEditor(pathname)}
        account={{
          email: user.email,
          name: face.name ?? user.name,
          image: face.image,
          profileHref: face.profileHref,
          role: levelChip(user.role),
          owner: face.owner === true,
          signOutAction: "/api/auth/logout",
        }}
        // In the rail (desktop) the panel flies out to the bell's right; in the phone bar it drops below.
        bell={(placement) => (
          <SuiteBell
            source={inboxSource}
            app="growth"
            product={HEAD.name}
            onNavigate={openNotice}
            side={placement === "rail" ? "right" : "bottom"}
            align={placement === "rail" ? "start" : "end"}
            triggerClassName={placement === "rail" ? "fx-rail-icon-btn" : "fx-menu-btn"}
            emptyHint="News from your emails and your audience lands here."
          />
        )}
        help={{ about: <p>{aboutFor(pathname)}</p>, shortcuts, docs: docsFor(pathname), open: helpOpen, onOpenChange: setHelpOpen }}
        bugReport={bugReports ? { route: screen?.label ?? null } : undefined}
        fox
      />
      <main className="fx-shell-main growth-main" id="growth-content" tabIndex={-1}>
        <TopBar crumbs={crumbs} />
        <PageFrameProvider value={frame}>{children}</PageFrameProvider>
      </main>
      {reviewAsked ? (
        <Drawer open onClose={keepPage} aria-label={REVIEW_DRAWER_LABEL}>
          <ReviewLoading heading={waitingWords(true)} onClose={keepPage} />
        </Drawer>
      ) : null}
      <Suspense>
        <SamePageSettles />
      </Suspense>
      <Suspense>
        <PlanNote />
      </Suspense>
      <SuiteKeys
        app="growth"
        destinations={pages.map((p) => ({ href: p.href, label: p.label, key: p.key, icon: <Icon name={p.icon as IconName} size={20} />, active: p.active }))}
        recentKey="growth:palette-recent"
        navigate={(href) => {
          open(href);
          router.push(href);
        }}
        onHelp={() => setHelpOpen(true)}
      />
    </div>
  );
}
