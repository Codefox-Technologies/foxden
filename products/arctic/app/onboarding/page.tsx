import { notFound, redirect } from "next/navigation";
import { getSessionCtx } from "@/lib/auth";
import { installWideRefusal } from "@/lib/playground-limits";
import { OnboardingPanel } from "@/components/settings/OnboardingPanel";
import { ArcticLockup } from "@/components/Logo";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const ctx = await getSessionCtx();
  if (!ctx) redirect("/signin?callbackUrl=/onboarding");
  if (ctx.role !== "admin") notFound();
  // The playground's setup check is its operators' (lib/playground.ts).
  if (installWideRefusal(ctx)) redirect("/");
  return (
    <main className="h-dvh overflow-y-auto px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <ArcticLockup height={24} />
        <h1 className="mb-2 mt-8 font-display text-3xl font-semibold text-foreground">Get your workspace ready</h1>
        <p className="mb-6 text-muted">Continue from your Foxden installation. You can leave and return to this page at any time.</p>
        <OnboardingPanel />
      </div>
    </main>
  );
}
