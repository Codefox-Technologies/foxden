import { Suspense, type ReactNode } from "react";
import { RouteProgress } from "@/packages/brand/react/RouteProgress";
import { Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { GrowthShell } from "@/components/shell/GrowthShell";
import { PageBoundary } from "@/components/shell/PageLoading";
import { PracticeAiNote } from "@/components/ai/PracticeAiNote";
import { PracticeAiInEditors } from "@/components/ai/PracticeAiInEditors";
import { requirePageUser } from "@/lib/auth/require";
import { bugReportDestination } from "@/lib/config/env";
import { accountFace } from "@/lib/settings/workspace";
import { getDb } from "@/lib/db/client";
import { waitingCounts } from "@/lib/outward/registry";
import { contactCount } from "@/lib/audience/summary";
import { inboxOpenForViewer } from "@/lib/inbox/queues";

/** Not an auth boundary (a layout is not one in Next): every page under it asks for its person itself too. */
export default async function SignedInLayout({ children, review }: { children: ReactNode; review?: ReactNode }) {
  const user = await requirePageUser();
  const db = getDb();
  // Not waited for: the page starts only once this layout is drawn. A figure that cannot be read is not drawn, and
  // never fails the page.
  const counts = Promise.all([waitingCounts(db, user), contactCount(db).catch(() => null), inboxOpenForViewer(db, user).catch(() => 0)]).then(([waiting, contacts, inbox]) => ({ waiting, contacts, inbox }));
  const face = await accountFace({ email: user.email, name: user.name });
  return (
    <>
      <GrowthShell
        user={{ email: user.email, name: user.name, role: user.role }}
        face={face}
        bugReports={bugReportDestination() !== null}
        inboxSource={inboxSourceFromEnv(process.env, "/api/notifications")}
        counts={counts}
      >
        <PracticeAiInEditors note={<PracticeAiNote />}>
          <PageBoundary>{children}</PageBoundary>
          {review}
        </PracticeAiInEditors>
      </GrowthShell>
      <Suspense>
        <RouteProgress label="Opening page" />
      </Suspense>
      <Toaster />
      <UpdateBanner product="growth" app="growth" healthUrl="/api/health" />
    </>
  );
}
