import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Fox } from "@brand/react/Fox";
import { PortalWordmark } from "@/components/brand";

/**
 * The frame around every signed-out portal screen.
 *
 * Sign-in, forgot password, set password, the error boundary and the 404 each
 * carried their own copy of `flex min-h-dvh items-center justify-center` over a
 * bare `max-w-sm` column, and the copies had already started to drift. It was
 * also, on an external surface, an unstyled column floating on the page
 * background — the first thing a partner ever sees of the client, two routes
 * away from a staff sign-in that gets a full editorial panel.
 *
 * A card, the client's name above the title, and the fox peeking over the top
 * edge on the one screen where a greeting belongs. On sign-in, from 1024px, a
 * accent panel beside the card says what the portal is for, in three lines: a
 * partner arriving from an email should know what they are signing in to.
 *
 * The card is the suite's standing card (`fx-card fx-screen-card`, ui.css),
 * the one Fennec's own sign-in is drawn on, so a partner and a rep meet the same
 * frame; the head is the client's, never ours. Not `SignInScreen` itself: the
 * portal keeps its welcome panel beside the card, which that component, owning
 * its whole page, has no place for.
 */
export function PortalAuthShell({
  name,
  title,
  subtitle,
  fox = false,
  logo,
  children,
  footer,
  welcome,
}: {
  /** The client's name. The error boundary has no database and passes none. */
  name?: string | null;
  title: string;
  subtitle?: ReactNode;
  /** The greeting. Sign-in only — it would be the wrong note on a 404. */
  fox?: boolean;
  /** The client's own logo (PART-15): shown instead of the fox where it is set. */
  logo?: string | null;
  children?: ReactNode;
  /** Under the card: the links and the small print that are not the task. */
  footer?: ReactNode;
  /** Sign-in only: what the portal is for, beside the card on a wide screen. */
  welcome?: { title: string; points: string[] };
}) {
  return (
    <main className="auth-screen flex min-h-dvh items-center justify-center gap-16 px-5 py-12 sm:px-6">
      {welcome ? (
        <section className="hidden max-w-md lg:block" aria-label={welcome.title}>
          <PortalWordmark name={name} className="text-sm text-muted-foreground" />
          <h2 className="mt-6 text-4xl leading-tight font-semibold tracking-[-0.03em] text-balance">{welcome.title}</h2>
          <ul className="mt-8 space-y-4">
            {welcome.points.map((point) => (
              <li key={point} className="flex items-start gap-3 text-base">
                <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
                  <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
                </span>
                <span className="text-muted-foreground">{point}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="w-full max-w-sm">
        <div className="fx-card fx-screen-card relative overflow-visible text-start">
          {logo ? (
            // An admin's link on another host, drawn as given (as the printed quote draws it).
            <img src={logo} alt="" className="mb-4 h-10 w-auto max-w-[60%] object-contain" />
          ) : fox ? (
            // Over the top edge, so it reads as looking into the card rather
            // than sitting in it. Decorative and aria-hidden by construction.
            <Fox action="peek" className="absolute -top-[30px] right-6" />
          ) : null}
          <PortalWordmark name={name} className="text-sm text-muted-foreground" />
          <h1 className="fx-screen-title mt-6 text-balance">{title}</h1>
          {subtitle ? <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p> : null}
          {children}
        </div>
        {footer ? <div className="mt-6 px-1">{footer}</div> : null}
      </div>
    </main>
  );
}
