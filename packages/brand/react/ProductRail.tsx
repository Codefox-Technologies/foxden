"use client";

import { isValidElement, type ComponentProps, type ReactNode } from "react";
import { Rail, type RailGroup, type RailItem, type RailProps, type RailSection, type RailSlotState } from "./Rail";
import { AppSwitcher } from "./AppSwitcher";
import { BugReportButton } from "./BugReportDialog";
import { PaletteTrigger } from "./CommandPalette";
import { Help } from "./Help";
import { SessionWatch } from "./SessionWatch";
import { Icon, type IconName } from "./icons";
import { ProductLockup, ProductMark } from "./Lockup";
import { PRODUCT_ART } from "./product-art.data";

/**
 * A den product's navigation, drawn the same way in every product (Anselm: "Navbar is pretty
 * inconsistent between product"). Each product had wired `Rail` by hand and each wired it differently: the bell in
 * the rail head in three and in the top bar in one, the search button in two, Help in the foot, the top bar or the
 * console, row icons at 18, 19 or 20px, lockups at three heights.
 *
 * Here the arrangement is decided once: the product's lockup and byline from `app` (never a copy), the suite
 * switcher beside it, the bell in the rail head and the phone bar, the search button over the rows, the g letters,
 * row icons at one size, and the foot as Report a bug, Help, then the product's own extras above the account.
 * What a product brings is what is its own: its pages, its bell (its feed and words, on the library's
 * `NotificationBell`), its Help text and its extras. Its colour comes from its accent, as before.
 */

/** A row whose icon may be a library icon name, drawn at the rail's one size. */
export type ProductRailItem = Omit<RailItem, "icon"> & { icon: IconName | ReactNode };
export type ProductRailGroup = Omit<RailGroup, "items"> & { items: ProductRailItem[] };

export interface ProductRailProps {
  /** The product, as a registry id (`packages/shared/src/apps/registry.ts`): its lockup, mark, name and switcher row. */
  app: string;
  /** Where the lockup goes: the product's home page. */
  home: string;
  /** The address the logo's plain anchors (the switcher's) use, when it differs from `home`: under a base path Next's Link prefixes `home`, a plain anchor is not. */
  homeHref?: string;
  /** The rail's rows, in order; a `RailSection` among them is the product's own block. */
  groups: (ProductRailGroup | RailSection)[];
  /** The signed-in person and how they sign out, drawn at the rail's foot. */
  account?: RailProps["account"];
  /** The product's bell, drawn twice: `"rail"` in the rail head, `"bar"` in the phone bar (the CSS shows one). */
  bell?: (placement: "rail" | "bar") => ReactNode;
  /** The search button's words; `false` draws none (a product with no palette). Defaults to the palette's own. */
  search?: string | false;
  /** Help in the rail foot, and the `?` key's popover when the product opens it. */
  help?: Omit<ComponentProps<typeof Help>, "className">;
  /**
   * The screen a bug report names; leave out where this instance has no bug intake (a button that 503s is worse than none).
   * `endpoint` is where the report is posted, for a product whose intake is not `/api/bug-report` (Pulse's `/api/bug-reports`).
   */
  bugReport?: { route: string | null; endpoint?: string };
  /** The product's own controls in the foot, after Report a bug and Help (Cape's theme and calm display). */
  footerExtra?: (state: RailSlotState) => ReactNode;
  /**
   * The switcher's rows, for a product whose server is another origin and so serves no `/api/suite-links` (Pulse's
   * web app hands over `suiteLinks("pulse", me.suite)`). Leave out and the switcher fetches them, as everywhere else.
   */
  links?: ComponentProps<typeof AppSwitcher>["links"];
  /** Persists the rail's width and collapse; defaults to `<app>:rail`. */
  storageKey?: string;
  /** The skip link's target, for example "#main". */
  skipTo?: RailProps["skipTo"];
  /** The small fox behind the account block that comes up for the first success. */
  fox?: RailProps["fox"];
  /** Lets a person pin destinations. */
  pinnable?: RailProps["pinnable"];
  /** A block that takes the rail's free height and scrolls. */
  afterNav?: RailProps["afterNav"];
  /**
   * A white-labelled install's own identity (Arctic's tenant name and logo): any field given replaces the one drawn
   * from `app`. Leave it out and the registry's lockup is drawn, as every other product does.
   */
  brand?: Partial<Omit<RailProps["brand"], "href">>;
}

/** The rail's one row-icon size, in px. */
export const RAIL_ICON = 20;

const isGroup = (group: ProductRailGroup | RailSection): group is ProductRailGroup => "items" in group;
const drawIcon = (icon: IconName | ReactNode) =>
  typeof icon === "string" && !isValidElement(icon) ? <Icon name={icon as IconName} size={RAIL_ICON} /> : icon;

/** A den product's navigation, arranged the same in every product; the product brings its pages, bell and Help. */
export function ProductRail({ app, home, homeHref, groups, account, bell, search, help, bugReport, footerExtra, storageKey, brand, links, ...rest }: ProductRailProps) {
  const name = brand?.name ?? PRODUCT_ART[app]?.label ?? app;
  const rows = groups.map((group) =>
    isGroup(group) ? { ...group, items: group.items.map((item) => ({ ...item, icon: drawIcon(item.icon) })) } : group,
  );
  const foot = bugReport || help || footerExtra;
  return (
    <>
    <SessionWatch />
    <Rail
      {...rest}
      label={`${name} navigation`}
      storageKey={storageKey ?? `${app}:rail`}
      goKeys
      brand={{
        href: home,
        // Canon v9 4.2: the rail is the species' deep, so the on-dark lockup with the byline beneath (den-v9.css
        // sizes the head at 26px and the byline at 13px). The phone bar is the page's own ground, white under v9 and
        // dark in a product's dark theme, so its lockup follows the theme rather than pinning the on-light cut (:
        // pinned, Fennec's dark phone bar drew dark ink on dark and the name vanished).
        lockup: <ProductLockup app={app} ground="dark" byline />,
        lockupOnLight: <ProductLockup app={app} height={24} />,
        mark: <ProductMark app={app} size={22} />,
        topbarMark: <ProductMark app={app} size={24} />,
        ...brand,
        name,
      }}
      groups={rows}
      account={account}
      switcherLockup={(art, to) => (
        <AppSwitcher app={app} links={links} variant="lockup" home={homeHref ? { ...to, href: homeHref } : to}>
          {art}
        </AppSwitcher>
      )}
      headExtra={bell?.("rail")}
      topbarExtra={bell?.("bar")}
      beforeNav={search === false ? undefined : ({ collapsed }) => <PaletteTrigger label={search} compact={collapsed} />}
      footerExtra={
        foot
          ? (state) => (
              <>
                {bugReport && <BugReportButton compact={state.collapsed} route={bugReport.route} endpoint={bugReport.endpoint} />}
                {help && <Help {...help} row compact={state.collapsed} />}
                {footerExtra?.(state)}
              </>
            )
          : undefined
      }
    />
    </>
  );
}
