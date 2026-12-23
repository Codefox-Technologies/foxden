"use client";

import { isValidElement, type ComponentProps, type ReactNode } from "react";
import { Rail, type RailGroup, type RailItem, type RailProps, type RailSection, type RailSlotState } from "./Rail";
import { placeName, placeOf } from "../../shared/src/apps/places";
import { AppSwitcher } from "./AppSwitcher";
import { BugReportButton } from "./BugReportDialog";
import { PaletteTrigger } from "./CommandPalette";
import { Help } from "./Help";
import { SessionWatch } from "./SessionWatch";
import { Icon, type IconName } from "./icons";
import { PlaceLockup, ProductLockup, ProductMark } from "./Lockup";
import { PRODUCT_ART } from "./product-art.data";

/**
 * A den product's navigation, arranged once for every product: lockup, switcher, bell, search, letters, icon size
 * and foot. A product brings only its pages, its bell, its Help text and its extras.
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
   * The screen a bug report names. Omit this prop when the instance has no bug intake.
   * Set `endpoint` if the product accepts reports at a path other than `/api/bug-report`.
   */
  bugReport?: { route: string | null; endpoint?: string };
  /** The product's own controls in the foot, after Report a bug and Help (Cape's theme and calm display). */
  footerExtra?: (state: RailSlotState) => ReactNode;
  /**
   * Pass `suiteLinks(app, me.suite)` when the product's server is on another origin.
   * Otherwise the switcher fetches the rows from `/api/suite-links`.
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
  /** A nav longer than its window fades at an edge with more past it, so it says it scrolls (Rail's own words). */
  fadeEdges?: RailProps["fadeEdges"];
  /** The page is an editor: the rail starts as the icon column, with its own remembered toggle (Rail's own words). */
  fold?: RailProps["fold"];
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
  // Its place in the suite (Customers, Phone), as the switcher says it; an app that is no place keeps its own name.
  const name = brand?.name ?? placeName(app, PRODUCT_ART[app]?.label ?? app);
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
        // The rail is the species' deep, so it takes the on-dark lockup. The phone bar is the page's own ground, dark in a
        // dark theme, so its lockup follows the theme: pinned to the on-light cut, the name vanishes there.
        lockup: placeOf(app) ? <PlaceLockup mark={<ProductMark app={app} size={26} />} name={name} byline={app !== "management"} /> : <ProductLockup app={app} ground="dark" byline />,
        lockupOnLight: placeOf(app) ? <PlaceLockup mark={<ProductMark app={app} size={26} />} name={name} /> : <ProductLockup app={app} height={24} />,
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
