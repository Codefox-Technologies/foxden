import type { ReactNode } from "react";
import styles from "@/components/dashboard/dashboard.module.css";
import Sidebar from "@/components/dashboard/Sidebar";
import { Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { bugReportDestination } from "@/lib/config/env";
import { settingsInAdmin, updatesInAdmin } from "@/lib/config/in-admin";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { accountFace } from "@/lib/config/org";
import { PLAYGROUND_SEND_NOTE, playground, playgroundNotice } from "@/lib/playground";

/** Session-guarded dashboard shell: no user → /login (or /setup on first boot). */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  // Their name and photo as Codefox Admin holds them, for the rail's account block.
  const face = await accountFace({ email: user.email, name: user.name });
  // The public playground's standing note sits in the rail's foot on every
  // page: a note, not a status, so it is not announced on each visit.
  const sandbox = playground();

  return (
    <div className={styles.shellFlex}>
      <Sidebar
        user={{ email: user.email, name: user.name, role: user.role }}
        face={face}
        sandbox={sandbox !== null}
        bugReports={bugReportDestination() !== null}
        inAdmin={settingsInAdmin()}
        updatesInAdmin={updatesInAdmin() !== null}
        playground={sandbox ? { notice: playgroundNotice(sandbox), detail: PLAYGROUND_SEND_NOTE } : null}
      />
      <div className={styles.shellMain}>
        {children}
      </div>
      <Toaster />
      {/* Signed in by this point (requirePageUser above): the suite's once-per-build notice. */}
      <UpdateBanner product="corsac" app="corsac" healthUrl="/api/healthz" />
    </div>
  );
}
