import type { ComponentProps, ElementType, ReactNode } from "react";
import { cx } from "./cx";
import { Segmented } from "./Filter";
import { Icon } from "./icons";
import { LAYOUT_MESSAGES, type LayoutMessages } from "./messages/layout";
import { SettingsPicker } from "./SettingsPicker";

/**
 * Native disclosures keep the settings menu and builder rails usable before hydration. Products filter one section
 * registry into nav and content before rendering.
 */
export interface SettingsNavItem extends Omit<ComponentProps<"a">, "children"> {
  /** Destination for this settings section. */
  href: string;
  /** Visible section name, also used in the mobile picker. */
  label: string;
  /** Decorative icon before the section name. */
  icon?: ReactNode;
  /** Marks this section as the current page and names the mobile picker. */
  current?: boolean;
  /** The row leads out of the product, to Foxden Admin: a plain link, marked as going out. */
  inAdmin?: boolean;
}
export interface SettingsNavGroup {
  /** Heading for this group of settings links. */
  group: string;
  /** Links in display order; empty groups are omitted. */
  items: readonly SettingsNavItem[]
}
export interface SettingsMenuProps {
  /** Grouped settings navigation: the desktop list and the narrow-screen disclosure draw the same rows. */
  nav: readonly SettingsNavGroup[];
  /** Accessible name of the settings navigation. */
  label: string;
  /** The link a row inside the product is drawn with (the product's router link), so a section opens without a page load; a plain anchor by default. A row into Admin is always a plain anchor. */
  linkAs?: ElementType;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<LayoutMessages>;
  /** Additional classes on the desktop list's wrapper (a product's sticky placement). */
  className?: string;
  /** The level of each group's heading, under the page's own headings; defaults to 3. */
  headingLevel?: 2 | 3;
}
function SettingsLinks({ nav, label, linkAs: Row = "a", words, headingLevel = 3 }: Pick<SettingsMenuProps, "nav" | "label" | "linkAs" | "words" | "headingLevel">) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return <nav className="fx-settings-nav" aria-label={label}>
    {nav.filter(group => group.items.length).map(group => <div className="fx-settings-nav-group" key={group.group}>
      <Heading className="fx-settings-nav-label">{group.group}</Heading>
      {/* The key before the spread: after it, the compiler hands the link its two children as an unkeyed array. */}
      {group.items.map(({ label: name, icon, current, inAdmin, className, ...props }) => {
        const Link: ElementType = inAdmin ? "a" : Row;
        return <Link key={props.href} {...props} className={cx("fx-settings-nav-link", className)} aria-current={current && !inAdmin ? "page" : undefined}>
          {icon && <span className="fx-layout-icon" aria-hidden="true">{icon}</span>}<span>{name}</span>
          {inAdmin && <><span className="fx-layout-icon fx-settings-nav-out" aria-hidden="true"><Icon name="arrow-up-right" size={14} /></span><span className="fx-sr-only">{words?.inAdmin ?? LAYOUT_MESSAGES.inAdmin}</span></>}
        </Link>;
      })}
    </div>)}
  </nav>;
}
/**
 * A product's settings menu: the groups as a side list at desk width and, below it, one row naming the page you are
 * on that opens the same list (a native disclosure, usable before hydration). Build `nav` with `settingsMenu()`
 * (`settings-menu.ts`), which applies the suite's three parts and what Admin holds; `SettingsLayout` draws it beside
 * the page, and a product with its own frame draws it alone.
 */
export function SettingsMenu({ nav, label, linkAs, words, className, headingLevel }: SettingsMenuProps) {
  const current = nav.flatMap(group => group.items).find(item => item.current);
  return <>
    <div className={cx("fx-settings-desktop", className)}><SettingsLinks nav={nav} label={label} linkAs={linkAs} words={words} headingLevel={headingLevel} /></div>
    <SettingsPicker className="fx-settings-mobile">
      <summary className="fx-settings-picker">{current?.icon && <span className="fx-layout-icon" aria-hidden="true">{current.icon}</span>}<span>{current?.label ?? words?.chooseSection ?? LAYOUT_MESSAGES.chooseSection}</span><Icon name="chevron-down" /></summary>
      <SettingsLinks nav={nav} label={label} linkAs={linkAs} words={words} headingLevel={headingLevel} />
    </SettingsPicker>
  </>;
}
export interface SettingsLayoutProps extends Omit<ComponentProps<"div">, "title"> {
  /** Grouped settings navigation shared by the desktop rail and mobile disclosure. */
  nav: readonly SettingsNavGroup[];
  /** Page heading and accessible name for the settings navigation. */
  title: string;
  /** The page's own head band draws the title (its h1): the frame draws no heading of its own, and `title` still names the navigation. Defaults to false. */
  titleInHead?: boolean;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<LayoutMessages>;
}
/** Settings page frame with persistent desktop navigation and a native mobile section disclosure. */
export function SettingsLayout({ nav, title, titleInHead = false, words, children, className, ...props }: SettingsLayoutProps) {
  return <div {...props} className={cx("fx-settings-layout-frame", className)}>
    {!titleInHead && <h1 className="fx-settings-layout-title">{title}</h1>}
    <div className="fx-settings-layout">
      <SettingsMenu nav={nav} label={title} words={words} />
      <div className="fx-settings-layout-content">{children}</div>
    </div>
  </div>;
}

export interface SettingsSectionProps extends Omit<ComponentProps<"section">, "title"> {
  /** Section heading above its settings rows. */
  title: ReactNode;
  /** Decorative icon beside the section heading. */
  icon?: ReactNode;
  /** Explanation beneath the heading. */
  description?: ReactNode;
  /** Section-specific controls beside the heading. */
  actions?: ReactNode;
  /** Keeps title as the heading for assistive technology but hides it visually, when the page's own heading already says it; defaults to false. */
  titleHidden?: boolean;
}
/** Promotes Fennec's section head: purpose and its own actions, above the rows. */
export function SettingsSection({ title, icon, description, actions, titleHidden, children, className, ...props }: SettingsSectionProps) {
  return <section {...props} className={cx("fx-settings-section", className)}>
    <header className="fx-settings-section-head">
      {icon && <span className="fx-layout-icon" aria-hidden="true">{icon}</span>}
      <div className="fx-settings-section-heading"><h2 className={cx("fx-settings-section-title", titleHidden && "fx-sr-only")}>{title}</h2>{description != null && <p className="fx-layout-description">{description}</p>}</div>
      {actions != null && <div className="fx-layout-actions">{actions}</div>}
    </header>
    <div className="fx-settings-section-body">{children}</div>
  </section>;
}

export interface DetailLayoutProps extends ComponentProps<"div"> {
  /** Primary record content. */
  main: ReactNode;
  /** Supporting sections, normally composed from Cards. */
  aside: ReactNode;
  /** Visible heading and accessible name for the supporting aside. */
  asideTitle: string;
  /** Keeps asideTitle as the heading and accessible name but hides it visually, when the aside's card has its own header; defaults to false. */
  asideTitleHidden?: boolean;
}
/** Supply Cards as the aside's sections. Each keeps its own header and body. */
export function DetailLayout({ main, aside, asideTitle, asideTitleHidden, className, ...props }: DetailLayoutProps) {
  return <div {...props} className={cx("fx-detail-frame", className)}>
    <div className="fx-detail-layout"><div className="fx-detail-main">{main}</div><aside className="fx-detail-aside" aria-label={asideTitle}><h2 className={cx("fx-detail-aside-title", asideTitleHidden && "fx-sr-only")}>{asideTitle}</h2>{aside}</aside></div>
  </div>;
}

export interface WorkspaceProps extends ComponentProps<"div"> {
  /** Content of the leading workspace rail. */
  start: ReactNode;
  /** Primary document or builder canvas. */
  canvas: ReactNode;
  /** Content of the trailing inspector rail. */
  end: ReactNode;
  /** Leading rail name and disclosure label; defaults to Fields. */
  startLabel?: string;
  /** Accessible name of the canvas region; defaults to Document canvas. */
  canvasLabel?: string;
  /** Trailing rail name and disclosure label; defaults to Inspector. */
  endLabel?: string;
  /** Leading disclosure icon; defaults to a file mark. */
  startIcon?: ReactNode;
  /** Trailing disclosure icon; defaults to a users mark. */
  endIcon?: ReactNode;
  /** Native open state of the leading rail; defaults to true. */
  startOpen?: boolean;
  /** Native open state of the trailing rail; defaults to true. */
  endOpen?: boolean;
  /** Called with the leading disclosure's open state after a native toggle. */
  onStartOpenChange?: (open: boolean) => void;
  /** Called with the trailing disclosure's open state after a native toggle. */
  onEndOpenChange?: (open: boolean) => void;
  /** Count beside the leading pane's title, such as fields placed. */
  startCount?: ReactNode;
  /** Controls at the end of the leading pane's head, such as Detect fields. */
  startActions?: ReactNode;
  /** Count beside the trailing pane's title, such as signers. */
  endCount?: ReactNode;
  /** Controls at the end of the trailing pane's head, such as Add recipient. */
  endActions?: ReactNode;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<LayoutMessages>;
  /** Fills the frame's height while the three panes sit side by side: each pane scrolls on its own and the page does not. Stacked, the workspace flows as a document. Give the frame a definite height. */
  fill?: boolean;
  /** Stacked (a narrow frame), the one pane shown under a switch naming all three; side by side, all three show and this changes nothing. Defaults to the canvas. */
  pane?: WorkspacePane;
  /** Called with the pane the stacked switch chose; supplying it draws the switch. */
  onPaneChange?: (pane: WorkspacePane) => void;
}
/** One of a workspace's three panes, as its stacked switch names them. */
export type WorkspacePane = "start" | "canvas" | "end";
/**
 * An open pane's head is its title, count and actions, with the native summary as the fold button; a folded rail
 * is its icon.
 */
function WorkspaceSide({ side, label, icon, count, actions, open, onOpenChange, children }: { side: "start" | "end"; label: string; icon: ReactNode; count?: ReactNode; actions?: ReactNode; open: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  return <details className={side === "start" ? "fx-workspace-side fx-workspace-start" : "fx-workspace-side fx-workspace-end"} open={open} onToggle={onOpenChange ? event => onOpenChange(event.currentTarget.open) : undefined}>
    <summary className="fx-workspace-toggle" title={label}><span className="fx-layout-icon" aria-hidden="true">{icon}</span><span className="fx-workspace-label">{label}</span><Icon name={side === "start" ? "chevron-left" : "chevron-right"} /></summary>
    <div className="fx-workspace-head"><span className="fx-workspace-title">{label}</span>{count != null && <span className="fx-count fx-workspace-count">{count}</span>}{actions != null && <div className="fx-workspace-actions">{actions}</div>}</div>
    <div className="fx-workspace-side-body" role="region" aria-label={label} tabIndex={0}>{children}</div>
  </details>;
}
/** startOpen/endOpen are native disclosure props; omit them for open rails.
 * The browser owns toggling without JS. A client can observe onToggle through
 * the callbacks, or control the open props when coordinating a workspace. */
export function Workspace({ start, canvas, end, words, startLabel = words?.fields ?? LAYOUT_MESSAGES.fields, canvasLabel = words?.documentCanvas ?? LAYOUT_MESSAGES.documentCanvas, endLabel = words?.inspector ?? LAYOUT_MESSAGES.inspector, startIcon, endIcon, startOpen = true, endOpen = true, onStartOpenChange, onEndOpenChange, startCount, startActions, endCount, endActions, fill, pane = "canvas", onPaneChange, className, ...props }: WorkspaceProps) {
  return <div {...props} className={cx("fx-workspace-frame", className)} data-fill={fill || undefined} data-pane={onPaneChange ? pane : undefined}>
    {onPaneChange && <div className="fx-workspace-switch"><Segmented label={words?.paneSwitch ?? LAYOUT_MESSAGES.paneSwitch} value={pane} onValueChange={next => onPaneChange(next as WorkspacePane)}
      options={[{ value: "start", label: startLabel }, { value: "canvas", label: canvasLabel }, { value: "end", label: endLabel }]} /></div>}
    <div className="fx-workspace">
      <WorkspaceSide side="start" label={startLabel} icon={startIcon ?? <Icon name="file" />} count={startCount} actions={startActions} open={startOpen} onOpenChange={onStartOpenChange}>{start}</WorkspaceSide>
      <div className="fx-workspace-canvas" role="region" aria-label={canvasLabel} tabIndex={0}>{canvas}</div>
      <WorkspaceSide side="end" label={endLabel} icon={endIcon ?? <Icon name="users" />} count={endCount} actions={endActions} open={endOpen} onOpenChange={onEndOpenChange}>{end}</WorkspaceSide>
    </div>
  </div>;
}
