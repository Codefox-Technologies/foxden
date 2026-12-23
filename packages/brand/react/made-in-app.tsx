import { placeName } from "../../shared/src/apps/places";
import { Icon } from "./icons";
import { APPS_MESSAGES, type AppsMessages } from "./messages/apps";
import { NAVIGATION_MESSAGES } from "./messages/navigation";
import { VisuallyHidden } from "./Spinner";
import { SuiteHead } from "./SuiteHead";
import { toast } from "./toast-store";

export interface MadeInApp {
  /** The app it was made in, as a registry id. */
  app: string;
  /** What happened, in a few words ("Lead made", "Sent for signature"). */
  says: string;
  /** What the other app calls it, so the person knows it when they get there. */
  name?: string | null;
  /** It, in the other app; without one there is no Open. */
  href?: string | null;
  /** Where it opens; a new tab by default. Name a window to reuse one tab. */
  target?: string;
  /** This family's words, for a translated page; anything not named stays English. */
  words?: Partial<AppsMessages>;
}

/**
 * The answer to every press that makes something in another app: one toast with that app's logo, what was made and
 * Open. A refusal is not this: say it with `toastError`, or in the form that was refused.
 */
export function madeInApp({ app, says, name, href, target, words }: MadeInApp): string {
  const m = { ...APPS_MESSAGES, ...words };
  const place = placeName(app, app);
  const there = <VisuallyHidden>{` ${m.inApp(place)}${NAVIGATION_MESSAGES.opensInNewTab}`}</VisuallyHidden>;
  return toast(says, {
    tone: "success",
    description: [name, says.includes(place) ? null : place].filter(Boolean).join(" \u00b7 ") || undefined,
    lead: (
      <span className="fx-made-in" aria-hidden="true">
        <SuiteHead app={app} size={28} className="fx-app-logo" />
        <span className="fx-made-in-check"><Icon name="check" size={10} /></span>
      </span>
    ),
    ...(href ? { action: { label: <>{m.open}{there}</>, href, target } } : {}),
  });
}
