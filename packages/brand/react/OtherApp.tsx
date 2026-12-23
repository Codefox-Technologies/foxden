import type { ComponentProps, ReactNode } from "react";
import { placeName } from "../../shared/src/apps/places";
import { Button, type ButtonProps } from "./controls";
import { cx } from "./cx";
import { Icon } from "./icons";
import { APPS_MESSAGES, type AppsMessages } from "./messages/apps";
import { NAVIGATION_MESSAGES } from "./messages/navigation";
import { VisuallyHidden } from "./Spinner";
import { SuiteHead } from "./SuiteHead";

/**
 * What one app of the suite shows of another. An app is always called by its name in the menu
 * (`packages/shared/src/apps/places.ts`), which a screen reader hears where the eye has the logo. All of it
 * renders on the server; `words` translates it there. An app that is not connected must not be drawn: the caller
 * decides that before it asks.
 */

interface OtherApp {
  /** The other app, as a registry id (`fennec`, `recall`, `cape`). */
  app: string;
  /** This family's words, for a translated page; anything not named stays English. */
  words?: Partial<AppsMessages>;
}

const NEW_TAB = "_blank";

/** What a link into another app carries: its own tab, unless the caller names a window to reuse or stays in this one. */
function out(href: string, target: string) {
  return { href, target, rel: target === "_self" ? undefined : "noopener noreferrer" };
}

/** Read out after the words: which app it is in, unless they already name it, and that a link opens apart. */
function Heard({ words, place, says, target = "_self" }: { words: AppsMessages; place: string; says?: ReactNode; target?: string }) {
  const app = typeof says === "string" && says.includes(place) ? "" : `, ${words.inApp(place)}`;
  const apart = target === "_self" ? "" : NAVIGATION_MESSAGES.opensInNewTab;
  return app || apart ? <VisuallyHidden>{app}{apart}</VisuallyHidden> : null;
}

export interface AppRecordProps extends OtherApp, Omit<ComponentProps<"span">, "children"> {
  /** What the other app calls the record: a deal's title, a meeting's, a person's name. */
  name: ReactNode;
  /** The one line that matters here: a stage, a date, who has it. */
  detail?: ReactNode;
  /** Where the record stands, as a `Chip`, at the end of the row. */
  state?: ReactNode;
  /** The record in the other app. Left out or null for one this person may not open: it is named, and opens nothing. */
  href?: string | null;
  /** Where it opens; a new tab by default. Name a window to reuse one tab, or pass `_self`. */
  target?: string;
  /** Starts the line with the app's name; false under a heading that already says it. */
  place?: boolean;
  /** A second press on the row, such as a small button. */
  action?: ReactNode;
  /** `sm` is one line, for a side panel or a header; `default` puts the detail under the name. */
  size?: "default" | "sm";
}

/** A record that lives in another app: its logo, its name, one line of what matters. The whole row opens it. Spans all
 * through, so it may stand in a list item, a paragraph or a cell. */
export function AppRecord({ app, words, name, detail, state, href, target = NEW_TAB, place: says = true, action, size = "default", className, ...props }: AppRecordProps) {
  const m = { ...APPS_MESSAGES, ...words };
  const place = placeName(app, app);
  return (
    <span className={cx("fx-app-record", className)} data-app={app} data-size={size} {...props}>
      <SuiteHead app={app} size={size === "sm" ? 16 : 24} className="fx-app-logo" />
      <span className="fx-app-record-copy">
        {href ? (
          <a className="fx-app-record-name" {...out(href, target)} title={m.openIn(place)}>
            {name}
            <Heard words={m} place={place} target={target} />
            <Icon name="arrow-up-right" className="fx-app-record-go" />
          </a>
        ) : (
          <span className="fx-app-record-name">{name}<Heard words={m} place={place} /></span>
        )}
        {(says || detail) && (
          <span className="fx-app-record-detail">
            {says && <span className="fx-app-record-place">{place}</span>}
            {detail && <span>{detail}</span>}
          </span>
        )}
      </span>
      {(state || action) && <span className="fx-app-record-end">{state}{action}</span>}
    </span>
  );
}

export interface AppActionProps extends OtherApp, Omit<ButtonProps, "leading" | "trailing" | "asChild"> {
  /** Opens this address in the other app instead of being a button. */
  href?: string;
  /** Where `href` opens; a new tab by default. */
  target?: string;
}

/** A press that goes to another app, or makes something in it ("Add as a lead"): the suite's button, with that app's logo. */
export function AppAction({ app, words, href, target = NEW_TAB, children, size, ...props }: AppActionProps) {
  const m = { ...APPS_MESSAGES, ...words };
  const place = placeName(app, app);
  const logo = <SuiteHead app={app} size={size === "xs" ? 14 : 16} className="fx-app-logo" />;
  if (!href) {
    return <Button type="button" size={size} leading={logo} {...props}>{children}<Heard words={m} place={place} says={children} /></Button>;
  }
  return (
    <Button asChild size={size} leading={logo} trailing={<Icon name="arrow-up-right" />} {...props}>
      <a {...out(href, target)}>{children}<Heard words={m} place={place} says={children} target={target} /></a>
    </Button>
  );
}

/** Two apps side by side with the line between them: whole when they are joined, broken when they are not. The words beside it say which apps they are. Inside `[data-just-joined]` the line draws itself, once. */
export function AppsJoined({ apps, joined = true, size = 28 }: {
  /** The two apps, as registry ids. */
  apps: readonly [string, string];
  /** Whether they are connected; defaults to true. */
  joined?: boolean;
  /** Each logo's tile in px; defaults to 28. */
  size?: number;
}) {
  return (
    <span className="fx-apps-joined" data-joined={joined || undefined} aria-hidden="true">
      <SuiteHead app={apps[0]} tile size={size} />
      <span className="fx-apps-joined-line" />
      <SuiteHead app={apps[1]} tile size={size} />
    </span>
  );
}

export interface FromAppProps extends OtherApp, Omit<ComponentProps<"span">, "children"> {
  /** What it came from, in words ("From a call"); "From Phone" when left out. */
  children?: ReactNode;
  /** What it came from, in the other app. */
  href?: string | null;
  /** Where `href` opens; a new tab by default. */
  target?: string;
}

/** Where something came from: the other app's logo and a few words, quiet, on a line of its own or beside a date. */
export function FromApp({ app, words, children, href, target = NEW_TAB, className, ...props }: FromAppProps) {
  const m = { ...APPS_MESSAGES, ...words };
  const place = placeName(app, app);
  const says = children ?? m.from(place);
  return (
    <span className={cx("fx-from-app", className)} data-app={app} {...props}>
      <SuiteHead app={app} size={14} className="fx-app-logo" />
      {href ? <a {...out(href, target)} title={m.openIn(place)}>{says}<Heard words={m} place={place} says={says} target={target} /></a> : <span>{says}<Heard words={m} place={place} says={says} /></span>}
    </span>
  );
}

export interface AppNoteProps extends OtherApp, Omit<ComponentProps<"p">, "children"> {
  /** `asking` while the answer is on its way, `silent` when none came, `denied` when this person may not see it. */
  state: "asking" | "silent" | "denied";
  /** Better words for this place than the state's own. */
  children?: ReactNode;
  /** A way on, such as Try again. */
  action?: ReactNode;
}

/** The one quiet line in place of another app's records while it cannot say. Never an error: this page still works. */
export function AppNote({ app, words, state, children, action, className, ...props }: AppNoteProps) {
  const m = { ...APPS_MESSAGES, ...words };
  return (
    <p className={cx("fx-app-note", className)} data-app={app} data-state={state} role={state === "asking" ? "status" : undefined} {...props}>
      <SuiteHead app={app} size={16} className="fx-app-logo" />
      <span>{children ?? m[state](placeName(app, app))}</span>
      {action}
    </p>
  );
}
