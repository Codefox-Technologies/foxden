import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { Avatar } from "@brand/react/Avatar";
import { Fox } from "@brand/react/Fox";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { Card, buttonClass } from "@brand/react/controls";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_APPS, originFor } from "@codefox/shared/apps/registry.ts";
import { CardBody } from "@brand/react/Card";
import { ProductLockup } from "@brand/react/Lockup";
import { AuthChrome } from "@/components/auth-chrome";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { getProfile, type Profile } from "@/modules/profile/service";

/**
 * A person's own corner of the suite, the same for everybody who can sign in (not only the console's Owners): their
 * name and photo, their AI usage, their access, what was done on their account, and their assistant connections.
 * Every product's face and name in its sidebar leads here, with `?from=<app>` for the way back, which every tab keeps.
 */

export type ProfileTab = "you" | "usage" | "access" | "activity" | "connections";

const TABS: ReadonlyArray<{ value: ProfileTab; label: string; path: string }> = [
  { value: "you", label: "You", path: "/profile" },
  { value: "usage", label: "AI usage", path: "/profile/usage" },
  { value: "access", label: "Access", path: "/profile/access" },
  { value: "activity", label: "Activity", path: "/profile/activity" },
  { value: "connections", label: "Connections", path: "/connections" },
];

/** The product a person came from, by its id and only when this server knows where it is. */
export function cameFrom(from: string | undefined): { id: AppId; name: string; href: string } | null {
  if (!from || !APP_IDS.includes(from as AppId) || from === "management") return null;
  const href = originFor(from as AppId, process.env);
  const app = SUITE_APPS.find((entry) => entry.id === from);
  return href && app ? { id: from as AppId, name: app.name, href } : null;
}

/** `path` with the way back carried along, when there is one to carry. */
export function withFrom(path: string, from: string | undefined): string {
  if (!cameFrom(from)) return path;
  return `${path}${path.includes("?") ? "&" : "?"}from=${encodeURIComponent(from!)}`;
}

/** The signed-in person and their profile, or a redirect to sign-in that comes back to `path`. */
export async function requireProfile(path: string, from: string | undefined): Promise<Profile> {
  const identity = await getCurrentIdentity();
  if (!identity) redirect(`/signin?next=${encodeURIComponent(withFrom(path, from))}`);
  const profile = await getProfile(db, identity.identityId);
  if (!profile) redirect("/signin");
  return profile;
}

export function ProfileFrame({
  profile,
  tab,
  from,
  wide = false,
  fox,
  children,
}: {
  profile: Profile;
  tab: ProfileTab;
  from: string | undefined;
  /** Tables and charts get the wide card; the forms on "You" read better narrow. */
  wide?: boolean;
  /** The fox on the card's edge, when a tab has its own (Connections' celebrates). */
  fox?: ReactNode;
  children: ReactNode;
}) {
  const back = cameFrom(from);
  const shownName = profile.name ?? profile.email;
  const paths = new Map(TABS.map((entry) => [entry.value, entry.path]));
  return (
    // `AuthShell`'s ground and card, under the console's own name (the FOXDEN ADMIN lockup, as on sign-in) rather
    // than the bare Codefox wordmark: the profile is Admin's page, reached from Admin's own menu.
    <main className="fx-screen auth-stage px-4 pt-12 pb-20">
      <AuthChrome fallback={back?.href} />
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

      <div className="mt-5 -mx-1 overflow-x-auto">
        <SegmentedLinks
          variant="underline"
          size="sm"
          label="Your profile"
          current="page"
          value={tab}
          href={(value) => withFrom(paths.get(value) ?? "/profile", from)}
          options={TABS.map(({ value, label }) => ({ value, label }))}
        />
      </div>

      <div className="mt-5">{children}</div>

      {back && (
        <a className={`${buttonClass({ variant: "secondary" })} mt-8 w-full`} href={back.href}>Back to {back.name}</a>
      )}
      </CardBody></Card>
      </div>
    </main>
  );
}
