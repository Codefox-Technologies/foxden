import type { Metadata } from "next";
import { getDb } from "@/lib/db/client";
import { passwordLinkPerson } from "@/lib/people/people";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { SetPasswordForm } from "@/components/login/LoginForm";

export const metadata: Metadata = { title: "Set your password" };
export const dynamic = "force-dynamic";

/** Where a set-your-password link an admin made lands. A used or expired link says so, and where to go: the sign-in page, or a manager for a new one. */
export default async function PasswordPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ error?: string }> }) {
  const { token } = await params;
  const { error } = await searchParams;
  const person = await passwordLinkPerson(getDb(), token);
  return (
    <main className="fx-screen">
      <section className="fx-card fx-screen-card">
        <div className="fx-screen-brand"><span className="lib-lockup lib-lockup-shipped"><ProductLockup app="library" height={26} ground="light" /><CodefoxByline ground="light" className="lib-byline" /></span></div>
        <h1 className="fx-screen-title">Set your password</h1>
        {!person ? (
          <>
            <p className="fx-screen-body">This link has been used or has expired. If you have set your password already, sign in with it. If not, ask a manager for a new link.</p>
            <a className="fx-btn fx-btn-touch fx-screen-submit" href="/login">Go to sign in</a>
          </>
        ) : (
          <>
            <p className="fx-screen-body">For {person.email}. Use at least 12 characters.</p>
            {error && (
              <p role="alert" tabIndex={-1} className="fx-screen-alert">
                {error === "too_many" ? "Too many attempts. Wait a minute, then try again." : error === "mismatch" ? "The two passwords were not the same. Type the new one twice." : "Use a password of at least 12 characters."}
              </p>
            )}
            <SetPasswordForm token={token} refused={Boolean(error)} />
          </>
        )}
      </section>
    </main>
  );
}
