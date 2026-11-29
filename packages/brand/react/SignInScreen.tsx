import type { ReactNode } from "react";
import { Fox } from "./Fox";
import { SIGN_IN_MESSAGES, type NoAccessEntry, type SignInMessages } from "./messages/signIn";
import { ScreenField, ScreenSubmit } from "./ScreenField";

/**
 * The suite's sign-in screen — one card on the ground, the product's brand
 * device above the title, an SSO entry when the instance has one, then the
 * password form. Corsac and Pampas each drew this card themselves, one in a
 * CSS Module and one in Tailwind; what actually differed was the lockup, the
 * copy and which routes the links point at, and those are the props.
 *
 * Server-renderable: no state, no hooks (the fox and the form's fields are
 * client islands: `ScreenField` says what is wrong under a field before the
 * form is sent, `ScreenSubmit` says the sign-in is on its way).
 * The SSO entry is a LINK, not a button, so the form's submit stays the only
 * button named "Sign in" on the page (the e2e suites reach for it by that
 * name).
 */
export interface SsoEntry {
  /** Sign-in provider entry URL followed by the SSO link. */
  href: string;
  /** Visible name of the single-sign-on entry. */
  label: string;
  /** The provider's mark before the name (`GoogleMark`, `MicrosoftMark`), decorative: the label names the door. */
  icon?: ReactNode;
}

export interface SignInScreenProps {
  /** The lockup (and byline) block above the title. */
  brand: ReactNode;
  /** Screen heading; defaults to Sign in. */
  title?: string;
  /** One line under the title, when the product wants one. */
  intro?: string;
  /** A `role="status"` line — "your password has been changed". */
  notice?: string | null;
  /** A `role="alert"` line — the mapped `?error=` message. */
  error?: string | null;
  /** The single-sign-on entry when this instance has one configured, or its entries side by side
   *  when it has several (Library standalone: Google and Microsoft). */
  sso?: SsoEntry | readonly SsoEntry[] | null;
  /** Password form destination and optional post-sign-in return path. Leave it
   *  out and pass `children` instead when the product owns its own form. */
  form?: {
    /** URL receiving the email and password form by POST. */
    action: string;
    /** A same-origin path to land on after sign-in, carried as a hidden
     *  field. The route is what validates it. */
    next?: string;
    /** The address to put back in the field: a refused sign-in keeps what
     *  was typed (den gate G7). The password is never kept. */
    email?: string;
    /** The password door's own refusal ("that email and password don't
     *  match"), drawn inside the form and focused on arrival, so a screen
     *  reader reads it and Tab carries on into the fields. */
    refusal?: string | null;
  };
  /** The product's own sign-in form, drawn in place of the built-in one.
   *
   *  The built-in form is a plain `<form method="post">`, which is right for a
   *  product whose sign-in is a route that accepts a form POST. Culpeo's is a
   *  client-side JSON call guarded by an origin check, behind a session
   *  pre-check that redirects anybody already signed in — a mechanism this
   *  component cannot host. Rather than a third product drawing the whole card
   *  again (Corsac and Pampas each drew it once before this component existed),
   *  it keeps the card, the brand block, the title, the SSO doors and the foot,
   *  and brings its own middle.
   *
   *  Pass this or `form`. Passing both draws `children` and ignores `form`.
   *  A product supplying its own form owns its own labels and `fx-screen-field`
   *  classes, and the suites that reach for the submit button by name expect it
   *  to still be called "Sign in". */
  children?: ReactNode;
  /** Below the form — a "forgot your password?" link, a provisioning note. */
  footer?: ReactNode;
  /** A refusal about access, on a product connected to Admin (`noAccessEntry`): the card says it with a way back
   *  to Admin's home and draws no doors, no form and no children. */
  noAccess?: NoAccessEntry | null;
  /** The fox peeking over the card's top edge, once per session. On a
   *  browser where somebody has played with the fox it remembers them, and
   *  stands on the edge to wave instead. */
  fox?: boolean;
  /** This screen's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<SignInMessages>;
  /** Where the card stands: centred in the viewport (the default), or hung
   *  from a fixed top, so a product whose way in is several of these screens
   *  (sign in, first boot, an invitation, a reset) puts every title on the
   *  same line whatever the card's height (den gate G5, one frame). The top
   *  is where a sign-in card stands centred, so the usual card still reads as
   *  centred and a shorter one sits a little above the middle. */
  anchor?: "center" | "top";
}

/** Renders the shared sign-in card with optional SSO links and a password form. */
export function SignInScreen({
  brand,
  title,
  intro,
  notice,
  error,
  sso,
  form,
  children,
  footer,
  fox = false,
  words,
  anchor,
  noAccess,
}: SignInScreenProps) {
  const m = { ...SIGN_IN_MESSAGES, ...words };
  if (noAccess) {
    return (
      <main id="main" tabIndex={-1} className="fx-screen" data-anchor={anchor === "top" ? "top" : undefined}>
        <section className="fx-card fx-screen-card">
          <div className="fx-screen-brand">{brand}</div>
          <h1 className="fx-screen-title">{noAccess.title}</h1>
          {error && (
            <p role="alert" className="fx-screen-alert">
              {error}
            </p>
          )}
          <a href={noAccess.href} className="fx-btn fx-btn-touch fx-screen-cta">
            {noAccess.label}
          </a>
        </section>
      </main>
    );
  }
  const doors: readonly SsoEntry[] = !sso ? [] : "href" in sso ? [sso] : sso;
  // Only strings cross to the fields (client islands): a function in `words` cannot leave the server.
  const said = words && (Object.fromEntries(Object.entries(words).filter(([, v]) => typeof v === "string")) as Partial<SignInMessages>);
  return (
    <main id="main" tabIndex={-1} className="fx-screen" data-anchor={anchor === "top" ? "top" : undefined}>
      <section className="fx-card fx-screen-card">
        {fox && <Fox moment="perched" welcomeBack className="fx-screen-fox" />}
        <div className="fx-screen-brand">{brand}</div>
        <h1 className="fx-screen-title">{title ?? m.title}</h1>
        {intro && <p className="fx-screen-body">{intro}</p>}
        {notice && (
          <p role="status" className="fx-screen-body">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="fx-screen-alert">
            {error}
          </p>
        )}
        {doors.length > 0 && (
          <>
            {doors.map((door) => (
              <a key={door.href} href={door.href} className="fx-btn fx-btn-touch fx-screen-cta">
                {door.icon}
                {door.label}
              </a>
            ))}
            <div className="fx-screen-or" aria-hidden>
              {m.or}
            </div>
          </>
        )}
        {children ?? (form && (
          <form method="post" action={form.action}>
            {form.next && <input type="hidden" name="next" value={form.next} />}
            {form.refusal && (
              <p role="alert" tabIndex={-1} autoFocus className="fx-screen-alert">
                {form.refusal}
              </p>
            )}
            <ScreenField label={m.email} name="email" type="email" autoComplete="email" defaultValue={form.email} words={said} />
            <ScreenField label={m.password} name="password" type="password" autoComplete="current-password" words={said} />
            <ScreenSubmit pendingLabel={m.submitting}>{m.submit}</ScreenSubmit>
          </form>
        ))}
        {footer && <p className="fx-screen-foot">{footer}</p>}
      </section>
    </main>
  );
}
