import { buttonClass } from "@brand/react/controls";
import { AuthShell } from "@/components/auth-shell";

/**
 * The setup link's one refusal. A wrong token, no token, a link whose window
 * has shut and a console with no setup link at all are drawn exactly alike, so
 * the page never says which it was. `expired` is the one other thing it says,
 * and only to somebody who held a confirm page this console drew.
 */
export function SetupLinkClosed({ expired = false }: { expired?: boolean }) {
  return (
    <AuthShell>
      <h1 className="mt-9 text-2xl font-display font-semibold tracking-tight text-fg">Setup link</h1>
      <p role="alert" className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        {expired
          ? "That page was open for more than ten minutes. Open your setup link again."
          : "This setup link is closed. It stops working once somebody has signed in another way. Sign in instead."}
      </p>
      <a href="/signin" className={buttonClass({ className: "mt-7 w-full" })}>
        Sign in
      </a>
    </AuthShell>
  );
}
