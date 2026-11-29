import { PasswordResetForm } from "@/components/PasswordResetForm";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { emailAvailable } from "@/lib/email/transport";
export const dynamic = "force-dynamic";
export const metadata = { title: "Forgot your password?" };

/** "Forgot your password?", for a password account (`lib/auth/reset.ts`), on the suite's sign-in card. */
export default function ForgotPassword() {
  return (
    <SignInScreen
      brand={
        <>
          <ProductLockup app="communications" height={22} ground="light" className="brand-lockup" />
          <CodefoxByline ground="light" />
        </>
      }
      title="Forgot your password?"
      intro="Enter the address you sign in with, and we will email a link to choose a new password."
      fox
    >
      {emailAvailable() ? (
        <PasswordResetForm step="ask" />
      ) : (
        <p role="alert" className="fx-screen-alert">
          This server cannot send email yet, so no reset link can reach you. Ask whoever runs it to switch email on.
        </p>
      )}
    </SignInScreen>
  );
}
