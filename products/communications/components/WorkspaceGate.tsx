"use client";
import { useEffect, useState, type ReactNode } from "react";
import { loginPathWithReturn } from "@codefox/shared/auth/return-path.ts";
import { ApiError, errorMessage } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type { StaffWorkspace } from "@/lib/client/types";
import { EmptyState } from "@/packages/brand/react/feedback";
import { WorkspaceSkeleton } from "./WorkspaceSkeleton";

// Every staff page starts the same way: poll the workspace, send a signed-out
// operator to /login, and until the workspace lands show the placeholder, or
// the error with a retry. Inbox, Knowledge, People, About and the widget
// settings each carried these thirty lines; Knowledge's copy had already lost
// the EmptyState the others drew.
//
// The placeholder is WorkspaceSkeleton, which the route's Suspense fallback
// draws too. It used to be a centred spinner, so a staff member watched the
// wait change shape once before the content arrived.
export function WorkspaceGate({ children }: { children: (workspace: StaffWorkspace) => ReactNode }) {
  const [refresh, setRefresh] = useState(0);
  const workspace = usePoll<StaffWorkspace>("/workspace", refresh);
  useEffect(() => {
    // A full navigation with the page kept as `next`, never the client router: with Codefox on, /login redirects to
    // /api/auth/codefox/start, which a router (RSC) fetch would run once more (a second state cookie) before CORS
    // stops it at Admin.
    if (workspace.error instanceof ApiError && workspace.error.status === 401)
      location.assign(loginPathWithReturn(`${location.pathname}${location.search}`));
  }, [workspace.error]);
  if (workspace.data) return <>{children(workspace.data)}</>;
  // The same placeholder the route's Suspense fallback drew, so the wait does
  // not change shape halfway through it.
  if (!workspace.error) return <WorkspaceSkeleton />;
  return (
    <main className="loading-page">
      <EmptyState moment="error" title="Workspace unavailable">
        <p>{errorMessage(workspace.error)}</p>
        <button className="fx-btn" onClick={() => setRefresh((n) => n + 1)}>
          Try again
        </button>
      </EmptyState>
    </main>
  );
}
