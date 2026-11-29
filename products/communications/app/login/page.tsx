import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { codefoxAuthConfig, config, UNNAMED_ORG } from "@/lib/config";
import { LoginForm } from "@/components/LoginForm";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { noAccessEntry, signInError, signInNotice } from "@/packages/brand/react/messages/signIn";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { codefoxAdminAnswering, shouldAutoStartCodefox } from "@codefox/shared/auth/codefox-client.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { passwordDoor, signInDoors } from "@/lib/auth/codefox";
import { hasPasswordAccounts } from "@/lib/auth/service";
import { getDatabase } from "@/lib/db/client";
import { sessionStaff, STAFF_COOKIE } from "@/lib/http/auth";
import { organisationName } from "@/lib/org";
import { emailAvailable } from "@/lib/email/transport";
export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };


export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; signed_out?: string; local?: string }>;
}) {
  const params = await searchParams;
  const { error, next: rawNext } = params;
  // Where the person was headed; re-validated by every route it reaches.
  const next = safeReturnPath(rawNext) ?? undefined;
  // Someone already signed in goes straight on. Asked here rather than by the browser, whose check answered 401 to
  // every visitor and logged it as an error on a first visit; a check that cannot answer shows the form.
  const signedIn = await sessionStaff((await cookies()).get(STAFF_COOKIE)?.value).catch(() => null);
  if (signedIn) redirect(next ?? "/inbox");
  const doors = signInDoors();
  const codefoxHref = doors.codefox
    ? next ? `/api/auth/codefox/start?next=${encodeURIComponent(next)}` : "/api/auth/codefox/start"
    : undefined;
  // Signed in once, signed in everywhere (the suite rule, `shouldAutoStartCodefox`, as Corsac's page asks it):
  // with Codefox on, go straight to Admin, which sends a person it already knows back signed in. The page is
  // drawn only for a refusal (`error`), a sign-out just done (`signed_out`) and the password door (`?local=1`,
  // the way in while Admin is down). Only while Admin answers (`codefoxAdminAnswering`, a short look remembered for
  // a few seconds): with Admin down the page draws itself, as before, rather than strand the visitor.
  const issuer = codefoxHref ? codefoxAuthConfig()?.issuer : undefined;
  const answering = issuer ? await codefoxAdminAnswering(issuer) : true;
  if (codefoxHref && issuer && shouldAutoStartCodefox(doors.codefox, params) && answering) {
    redirect(codefoxHref);
  }
  // Only asked while connected to Admin; a database that cannot answer keeps the break-glass link rather than hiding it.
  const password = passwordDoor(doors.codefox, doors.codefox ? await hasPasswordAccounts(getDatabase()).catch(() => true) : true);
  // Admin down: say so, and open the password form rather than leave it behind a link nobody knows to press.
  const adminDown = Boolean(codefoxHref && issuer && !answering);
  const org = organisationName();
  // The suite's sign-in card. Culpeo drew this screen itself until canon v9;
  // Corsac and Pampas each drew it once too, which is why it is a component at
  // all. What is Culpeo's is the form in the middle: its sign-in is a client
  // JSON call behind a session pre-check, not the component's form POST, so it
  // comes through the children slot. The SSO door, the card, the title and the
  // foot are the shared ones.
  return (
    <SignInScreen
      brand={
        <>
          <ProductLockup app="communications" height={22} ground="light" className="brand-lockup" />
          <CodefoxByline ground="light" />
        </>
      }
      noAccess={noAccessEntry(error, adminHome({ CODEFOX_AUTH_ISSUER: codefoxAuthConfig()?.issuer }))}
      title="Welcome back."
      intro={`Sign in to ${org} to keep the conversation moving.`}
      fox
      footer="Need an account? Ask someone who can manage Culpeo."
      notice={adminDown ? `Admin, where you usually sign in, is not answering right now.${password === "none" ? " Try again in a moment." : " You can sign in with a password below."}` : signInNotice(params.signed_out, false)}
    >
      <LoginForm
        next={next}
        codefoxHref={codefoxHref}
        codefoxLabel={operatorDoorLabel(org === UNNAMED_ORG ? null : org)}
        password={adminDown && password === "link" ? "form" : password}
        forgot={emailAvailable()}
        // The suite's words for the Codefox leg's refusals (`messages/signIn`).
        initialError={signInError(error, "Culpeo") ?? undefined}
      />
    </SignInScreen>
  );
}
