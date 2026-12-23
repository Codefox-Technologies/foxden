import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { Avatar } from "@brand/react/Avatar";
import { Fox } from "@brand/react/Fox";
import { Card, buttonClass } from "@brand/react/controls";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_APPS, originFor } from "@codefox/shared/apps/registry.ts";
import { CardBody } from "@brand/react/Card";
import { ProductLockup } from "@brand/react/Lockup";
import { Toaster } from "@brand/react/Toaster";
import { AuthChrome } from "@/components/auth-chrome";
import { TodayButton } from "@/components/today-button";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { getProfile, type Profile } from "@/modules/profile/service";
import { dayPageFor } from "@/modules/today/service";

/**
 * For everybody who can sign in, not only Owners. Products link here with `?from=<app>` for the way back,
 * which both pages keep.
 */

/** By its id, and only when this server knows where it is. */
function cameFrom(from: string | undefined): { id: AppId; name: string; href: string } | null {
  if (!from || !APP_IDS.includes(from as AppId) || from === "management") return null;
  const href = originFor(from as AppId, process.env);
  const app = SUITE_APPS.find((entry) => entry.id === from);
  return href && app ? { id: from as AppId, name: app.name, href } : null;
}

export function withFrom(path: string, from: string | undefined): string {
  if (!cameFrom(from)) return path;
  return `${path}${path.includes("?") ? "&" : "?"}from=${encodeURIComponent(from!)}`;
}

export async function requireProfile(path: string, from: string | undefined): Promise<Profile> {
  const identity = await getCurrentIdentity();
  if (!identity) redirect(`/signin?next=${encodeURIComponent(withFrom(path, from))}`);
  const profile = await getProfile(db, identity.identityId);
  if (!profile) redirect("/signin");
  return profile;
}

export async function ProfileFrame({
  profile,
  from,
  wide = false,
  fox,
  children,
}: {
  profile: Profile;
  from: string | undefined;
  wide?: boolean;
  fox?: ReactNode;
  children: ReactNode;
}) {
  const back = cameFrom(from);
  const shownName = profile.name ?? profile.email;
  return (
    <main className="fx-screen auth-stage px-4 pt-12 pb-20">
      <AuthChrome dock={[]} fallback={back?.href} />
      <div className={`w-full ${wide ? "max-w-4xl" : "max-w-md"} min-w-0 wrap-anywhere`}>
      <div className="mb-4 flex justify-center"><ProductLockup app="management" height={28} /></div>
      <Card className="auth-card relative">{fox ?? <Fox moment="perched" welcomeBack className="fx-screen-fox" />}<CardBody>
      <div className="flex items-center gap-4">
        <Avatar name={shownName} image={profile.photoUrl} size="xl" label={shownName} />
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight text-fg">{shownName}</h1>
          <p className="mt-1 truncate text-sm text-muted-fg">{profile.email}</p>
        </div>
      </div>

      <div className="mt-5">{children}</div>

      {back && (
        <a className={`${buttonClass({ variant: "secondary" })} mt-8 w-full`} href={back.href}>Back to {back.name}</a>
      )}
      </CardBody></Card>
      </div>
      <TodayButton page={await dayPageFor(db, profile.identityId)} />
      <Toaster />
    </main>
  );
}
