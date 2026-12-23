import type { ReactNode } from "react";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import styles from "@/components/dashboard/dashboard.module.css";
import Sidebar from "@/components/dashboard/Sidebar";
import { Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { bugReportDestination } from "@/lib/config/env";
import { settingsInAdmin, updatesInAdmin } from "@/lib/config/in-admin";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { accountFace } from "@/lib/config/org";
import { PLAYGROUND_SEND_NOTE, playground, playgroundNotice } from "@/lib/playground";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  const face = await accountFace({ email: user.email, name: user.name });
  // A note, not a status, so it is not announced on each visit.
  const sandbox = playground();

  return (
    <div className={styles.shellFlex}>
      <Sidebar
        user={{ email: user.email, name: user.name, role: user.role }}
        face={face}
        inbox={inboxSourceFromEnv(process.env, withBasePath("/api/notifications"))}
        sandbox={sandbox !== null}
        bugReports={bugReportDestination() !== null}
        inAdmin={settingsInAdmin()}
        serverUrl={updatesInAdmin()}
        playground={sandbox ? { notice: playgroundNotice(sandbox), detail: PLAYGROUND_SEND_NOTE } : null}
      />
      <div className={styles.shellMain}>
        {children}
      </div>
      <Toaster />
      <UpdateBanner product="corsac" app="corsac" />
    </div>
  );
}
