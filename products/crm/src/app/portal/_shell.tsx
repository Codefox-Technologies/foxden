import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Fox } from "@brand/react/Fox";
import { PortalWordmark } from "@/components/brand";

/**
 * The head is the client's, never ours. Not `SignInScreen`: the portal keeps its welcome panel beside the
 * card, which that component has no place for.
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
  fox?: boolean;
  logo?: string | null;
  children?: ReactNode;
  footer?: ReactNode;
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
            <img src={logo} alt="" className="mb-4 h-10 w-auto max-w-[60%] object-contain" />
          ) : fox ? (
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
