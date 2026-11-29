import { PasswordResetForm } from "@/components/PasswordResetForm";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
export const dynamic = "force-dynamic";
export const metadata = { title: "Choose a new password" };

/** "Forgot your password?", for a password account (`lib/auth/reset.ts`), on the suite's sign-in card. */
export default async function ResetPassword({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <SignInScreen
      brand={
        <>
          <ProductLockup app="communications" height={22} ground="light" className="brand-lockup" />
          <CodefoxByline ground="light" />
        </>
      }
      title="Choose a new password"
      intro="One password for this account, at least 12 characters long."
      fox
    >
      {token ? (
        <PasswordResetForm step="choose" token={token} />
      ) : (
        <p role="alert" className="fx-screen-alert">This link is not complete. Ask for a new one from the sign-in page.</p>
      )}
    </SignInScreen>
  );
}
