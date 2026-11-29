import type { ReactNode } from "react";
import AdminShell from "@/components/AdminShell";
import { CurrentFormProvider } from "@/components/shell/current-form";
import { Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { bugReportDestination } from "@/lib/config/env";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { accountFace } from "@/lib/config/org";

/**
 * Shared operator chrome. Every page in this group must also guard itself.
 *
 * The group owns the rail and the top bar and nothing else. The reading column
 * belongs to each page, because the group holds two different kinds of screen:
 * documents, which want a capped measure and page padding, and the builder,
 * which is a workspace and wants the whole viewport. A container here quietly
 * crushed the builder's three panes into 1152px while several hundred pixels
 * of screen sat empty either side of them.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  // Their name and photo as Codefox Admin holds them, for the rail's account block.
  const face = await accountFace({ email: user.email, name: user.name });

  return (
    <CurrentFormProvider>
      <AdminShell
        user={{ email: user.email, name: user.name, role: user.role }}
        face={face}
        bugReports={bugReportDestination() !== null}
      >
        {children}
      </AdminShell>
      {/* One stack for every admin page: it outlives the card or banner that
          posted to it, including across the refresh an action triggers. */}
      <Toaster />
      {/* Signed in by this point (requirePageUser above): the suite's once-per-build notice. */}
      <UpdateBanner product="pampas" app="pampas" healthUrl="/api/healthz" />
    </CurrentFormProvider>
  );
}
