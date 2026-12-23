import type { SettingsGroupId } from "@codefox/shared/access/ia.ts";
import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { IconName } from "@/packages/brand/react/icons";

/** Client-safe: the shell draws it in the browser, so an area's nav module imports no server code. */

/** A page that is a rail row's own also has its go-to key. */
export interface NavPage {
  href: string;
  label: string;
  icon: IconName;
}

/** The go-to key is never `g`, the go-to prefix itself. */
export interface NavRow extends NavPage {
  key: string;
}

export interface AreaSettingsRow {
  id: string;
  group: SettingsGroupId;
  href: string;
  label: string;
  blurb: string;
  /** 40 characters at most (a phone cuts the rest). */
  row: string;
  /** Only for people who can manage Growth. */
  manage: boolean;
  /** Only while Growth runs alone. */
  alone?: boolean;
  icon: IconName;
  crumb: string;
}

export interface AreaNav {
  pages: NavPage[];
  settings: AreaSettingsRow[];
  /** Null for a page that is not its. */
  about(pathname: string): string | null;
  /** Null for a page that is not its. */
  crumbs(pathname: string): BreadcrumbItem[] | null;
}
