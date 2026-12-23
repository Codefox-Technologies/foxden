import Link from "next/link";
import { placeName } from "@codefox/shared/apps/places.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { providerDoorOpen, signInDoors } from "@/lib/auth/codefox";
import { requirePageActor } from "@/lib/auth/page";
import { listIdentityProviders } from "@/lib/auth/identity-providers";
import { reauthPath } from "@/lib/auth/reauth";
import { hasBreakGlassPassword } from "@/lib/auth/password";
import { googleOidcConfig } from "@/lib/config/env";
import { withReadSnapshot } from "@/lib/db/tx";
import { AuthScreen } from "@/components/brand/AuthScreen";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confirm it's you" };

const ERRORS: Record<string, string> = {
  stale: "The provider didn't ask you to sign in again. Try once more.",
  mismatch: "That was a different account. Confirm as the person signed in here.",
  refused: "Codefox didn't confirm you for this install. Ask a manager.",
  password: "That didn't work. After repeated failures, password sign-in pauses for 15 minutes.",
};

export default async function ReauthPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requirePageActor("/reauth");
  const sp = await searchParams;
  // The page that sent them here, for the way back once it is done.
  const next = safeReturnPath(sp.next);
  const back = next ? `&next=${encodeURIComponent(next)}` : "";
  const doors = signInDoors();
  const [providers, hasPassword] = await withReadSnapshot(async (tx) => [
    await listIdentityProviders(tx, { enabledOnly: true }),
    actor.principal.role === "admin" && (await hasBreakGlassPassword(tx, actor.principal.id)),
  ] as const);
  // Back from a confirmation that held: there is nothing left to ask, so no button asks it again.
  if (actor.recentAuth && sp.reauth !== "failed" && sp.confirmed) {
    return (
      <AuthScreen title="Confirm it's you" intro={`Signed in as ${actor.principal.email}.`} notice={next ? "Confirmed. You can go back and finish what you were doing." : "Confirmed. What you were doing is still open in the other tab: close this one and finish it there."}>
        <Link className="fx-btn fx-btn-touch fx-screen-cta" href={next ?? "/"}>{next ? "Go back and finish" : `Go to ${placeName("sechura", "Sechura")}`}</Link>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen title="Confirm it's you" intro={`Signed in as ${actor.principal.email}. Sign in again to continue.`}
      error={sp.reauth === "failed" ? "We couldn’t confirm your identity. Please sign in again with the same account." : sp.error ? ERRORS[sp.error] ?? "That didn't work. Please try again." : null}>
      <div className="wl-auth-sso">
      {doors.codefox && <form method="post" action="/api/auth/codefox/step-up">
        <input type="hidden" name="next" value={reauthPath("confirmed=1", next)} />
        <button className="fx-btn fx-btn-touch fx-screen-cta" type="submit">Confirm with Codefox</button>
      </form>}
      {doors.google && googleOidcConfig() && <a className="fx-btn fx-btn-touch fx-screen-cta" href={`/api/auth/google/start?intent=reauth${back}`}>Confirm with Google</a>}
      {providers.filter((p) => providerDoorOpen(p.kind, doors)).map((p) => <a key={p.key} className="fx-btn fx-btn-touch fx-screen-cta" href={`/api/auth/oidc/${p.key}/start?intent=reauth${back}`}>Confirm with {p.label}</a>)}
      </div>
      {hasPassword && (
        <form method="post" action="/api/auth/password" style={{ marginTop: 16 }}>
          <input type="hidden" name="intent" value="reauth" />
          {next && <input type="hidden" name="next" value={next} />}
          <ScreenField label="Recovery password" name="password" type="password" autoComplete="current-password" />
          <ScreenSubmit pendingLabel="Confirming…">Confirm with password</ScreenSubmit>
        </form>
      )}
      <form method="post" action="/api/auth/logout" className="fx-screen-foot">
        No way to confirm here?{" "}
        <button className="fx-btn fx-btn-ghost fx-btn-sm" type="submit">Sign out and sign in again</button>
      </form>
    </AuthScreen>
  );
}
