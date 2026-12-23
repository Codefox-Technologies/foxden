import { redirect } from "next/navigation";
import type { Actor } from "@/lib/access/actor";
import { requirePageActor } from "@/lib/auth/page";
import { clearOwnBreakGlassPassword, hasBreakGlassPassword, setOwnBreakGlassPassword } from "@/lib/auth/password";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { PendingButton } from "@/components/ui/PendingButton";
import { ServerForm } from "@/components/ui/ServerForm";
import { Field } from "@/packages/brand/react/Form";
import { PasswordInput } from "@/packages/brand/react/inputs";

const PATH = "/settings/security";

async function act(fn: (tx: Tx, actor: Actor) => Promise<unknown>, done: string): Promise<never> {
  const actor = await requirePageActor(PATH);
  let to = `${PATH}?notice=${done}`;
  try {
    await withCommandTx((tx) => fn(tx, actor));
  } catch (e) {
    if (!isDomainError(e)) throw e;
    to = e.code === "reauth_required" ? `/reauth?next=${encodeURIComponent(PATH)}` : `${PATH}?error=${encodeURIComponent(e.message)}`;
  }
  redirect(to);
}

async function setPassword(form: FormData) {
  "use server";
  await act((tx, actor) => setOwnBreakGlassPassword(tx, actor, String(form.get("password") ?? "")), "password");
}

async function clearPassword() {
  "use server";
  await act((tx, actor) => clearOwnBreakGlassPassword(tx, actor), "password_cleared");
}

export async function BreakGlass({ actor }: { actor: Actor }) {
  const hasPassword = await withReadSnapshot((tx) => hasBreakGlassPassword(tx, actor.principal.id));
  return (
    <section className="sx-pane" aria-labelledby="wl-bg">
      <header className="sx-pane-head">
        <h2 id="wl-bg" className="sx-pane-title">Recovery password</h2>
        <span className="sx-pill" data-colour={hasPassword ? "moss" : "grey"}>{hasPassword ? "Set" : "Not set"}</span>
      </header>
      <p className="sx-pane-note">For when single sign-on is down. Managers only, at least 12 characters. Five wrong tries pause it for 15 minutes. {hasPassword ? "You have a recovery password." : "You have no recovery password."}</p>
      <div className="sx-pane-form sx-bg-forms">
        <ServerForm action={setPassword} className="wl-form">
          <Field label="New password"><PasswordInput id="password" name="password" autoComplete="new-password" minLength={12} required /></Field>
          <div className="wl-row"><PendingButton className="fx-btn fx-btn-primary">{hasPassword ? "Replace password" : "Set password"}</PendingButton></div>
        </ServerForm>
        {hasPassword && <ServerForm action={clearPassword}><PendingButton className="fx-btn fx-btn-ghost">Remove password</PendingButton></ServerForm>}
      </div>
    </section>
  );
}
