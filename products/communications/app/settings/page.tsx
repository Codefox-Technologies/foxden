import { Suspense } from "react";
import { redirect } from "next/navigation";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { SettingsWorkspace } from "@/components/settings/SettingsWorkspace";
import { centralStatusGovernance } from "@/lib/access/feed";
import { centralStaffGovernance } from "@/lib/config";
import { serverSetupUrl } from "@/lib/org";
// The facts below are read from the environment at request time, so the page must not be
// baked into a build, where none is set: the same reason /login and /about give.
export const dynamic = "force-dynamic";
export const metadata = { title: "Settings" };
// The governance mode is read here, on the server, and handed down as a prop — not added to
// `GET /api/workspace`. It is a configuration fact, identical for every operator and not a
// row anybody can change, so putting it on the workspace payload would widen two contracts
// (the type and the OpenAPI operation) to carry something this page already has.
//
// The boundary is the one every staff route draws, and it is also what the screen's
// `useSearchParams` — the selected tab — needs to read the query at all.
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const setupUrl = serverSetupUrl();
  // Connected to Codefox Admin, every product is updated and restarted from Admin, so this product draws no
  // Updates tab (a setting has one home) and the tab's old address leads to where that is done now.
  if (setupUrl && (await searchParams).tab === "updates") redirect(setupUrl);
  return (
    <Suspense fallback={<WorkspaceSkeleton shape="form" />}>
      <SettingsWorkspace
        adminUrl={centralStaffGovernance()?.adminUrl ?? null}
        statusInAdmin={centralStatusGovernance() !== null}
        updatesInAdmin={setupUrl !== null}
      />
    </Suspense>
  );
}
