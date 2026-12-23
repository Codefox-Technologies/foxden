import { Suspense, type ReactNode } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { SettingsWorkspace } from "@/components/settings/SettingsWorkspace";
import { settingsInAdmin } from "@/lib/in-admin";
import { serverSetupUrl } from "@/lib/org";
// The facts below are read from the environment at request time, so no page of Settings may be baked into a build,
// where none is set: the same reason /login gives.
export const dynamic = "force-dynamic";
// Settings' frame, around every page of it (`SettingsWorkspace`): the menu and the workspace outlive a move from one
// page to the next. What Foxden Admin holds for this install is read here, on the server, and handed down as a prop,
// not added to `GET /api/workspace`: it is configuration, the same for everybody and not a row anybody can change.
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<WorkspaceSkeleton shape="form" />}>
      <SettingsWorkspace facts={{ inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl() }}>{children}</SettingsWorkspace>
    </Suspense>
  );
}
