import { Button } from "@brand/react/controls";
import { ProductLockup } from "@brand/react/Lockup";
import { SignInScreen } from "@brand/react/SignInScreen";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { ensureEstateClients, findClient } from "@/modules/oidc/clients";
import { isAllowedPostLogoutUri, withSignedOut } from "@/modules/oidc/logout";

export const metadata = { title: "Sign out" };
export const dynamic = "force-dynamic";

/**
 * Asks before a suite sign-out that `/api/end-session` could not prove this browser asked for (no hint, or one
 * that is not this browser's or this person's). The button POSTs back to it; "Stay signed in" goes back to the
 * product, which signs the person straight back in through this browser's Admin session.
 * The return address is checked here as it is there, so this page never links anywhere a client did not
 * register.
 */
export default async function SignOutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const clientId = single(params.client_id) ?? "";
  const returnTo = single(params.post_logout_redirect_uri) ?? "";
  await ensureEstateClients(db);
  const client = await findClient(db, clientId);
  if (!client || !isAllowedPostLogoutUri(returnTo, client.redirectUris)) redirect("/");
  if (!(await getCurrentIdentity())) redirect(withSignedOut(returnTo, "1"));
  // Staying means going back signed in: the product's sign-in page without the sign-out word starts a sign-in,
  // which this browser's live Admin session answers at once.
  const stay = withSignedOut(returnTo, null);

  return (
    <SignInScreen
      brand={<ProductLockup app="management" height={28} ground="light" />}
      title="Sign out everywhere?"
      intro="This signs you out of every Foxden app in this browser. Other devices stay signed in."
      fox
    >
      <form action="/api/end-session" method="post" className="mt-7">
        <input type="hidden" name="client_id" value={clientId} />
        <input type="hidden" name="post_logout_redirect_uri" value={returnTo} />
        <Button type="submit" variant="primary" className="w-full">
          Sign out
        </Button>
      </form>
      <a
        href={stay}
        className="mt-4 block text-center text-xs text-faint-fg underline underline-offset-4 hover:text-muted-fg"
      >
        Stay signed in
      </a>
    </SignInScreen>
  );
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
