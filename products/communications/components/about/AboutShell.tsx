"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { LogIn } from "lucide-react";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { api } from "@/lib/client/api";
import type { StaffWorkspace } from "@/lib/client/types";
import { AppShell } from "../AppShell";
import "../about.css";

/**
 * /about wears the shell, signed in and signed out.
 *
 * It used to be the one screen outside it: a full-bleed canvas with its own
 * header bar, its own width and its own padding, so arriving from any other
 * screen made the whole chrome disappear and come back. The reason it was
 * built that way is real and stays — it is public, and the bug it fixed was
 * that the one screen explaining Culpeo to somebody with no session was the
 * one screen they could not reach. So the shell comes to the page instead:
 * same `.fx-shell` structure, same `ProductRail`, and signed out the rail carries
 * the one destination a visitor has and a way in.
 */

/* The signed-out chrome. `account` is optional on `RailProps` and `footerExtra`
   is documented as the slot for "a product with its own account control", so
   this needs nothing from the Rail that is not already there, and nothing from
   `AppShell`, which stays the signed-in case untouched. */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="fx-shell">
      <ProductRail
        app="communications"
        // /inbox, the signed-in brand link, would bounce a visitor to /login.
        home="/about"
        // The one destination, written here rather than filtered out of
        // `destinations()`: that table answers "what may this role reach",
        // and a visitor with no session has no role to ask it about.
        groups={[{ items: [{ href: "/about", label: "About", active: true, icon: "info" }] }]}
        // No palette is mounted for a visitor, so no search button opens one.
        search={false}
        footerExtra={({ collapsed }) => (
          // Where the account block sits when there is an account. `title` only
          // once collapsed, and `.fx-rail-label` for the words, exactly as the
          // Rail's own rows do it — so the 72px column hides the same thing.
          <Link className="fx-btn fx-btn-primary about-signin" href="/login" title={collapsed ? "Sign in" : undefined}>
            <LogIn size={16} aria-hidden />
            <span className="fx-rail-label">Sign in</span>
          </Link>
        )}
      />
      <main className="fx-shell-main">{children}</main>
    </div>
  );
}

/**
 * Which of the two to draw, and this page's own gate rather than
 * `WorkspaceGate`.
 *
 * `WorkspaceGate` redirects to /login on a 401. That is right for every staff
 * screen and exactly wrong here: a 401 is the answer this page asked for, not
 * a failure, and redirecting on it is the bug /about was moved out of the
 * shell to fix in the first place.
 *
 * One request rather than `usePoll`'s two-second interval: a public page has
 * no reason to keep asking who is reading it, and signing in navigates away.
 *
 * `children` is server-rendered and handed to whichever shell wins, so the
 * page's content is in the HTML before this fetch and without it — with
 * JavaScript off a visitor reads the whole page inside the public chrome.
 */
export function AboutShell({ children }: { children: ReactNode }) {
  const [workspace, setWorkspace] = useState<StaffWorkspace>();
  useEffect(() => {
    let live = true;
    api<StaffWorkspace>("/workspace")
      .then((data) => {
        if (live) setWorkspace(data);
      })
      // Anything that is not a workspace — 401, 403, a dropped connection —
      // means the same thing to this page: draw the public chrome.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return workspace ? <AppShell workspace={workspace}>{children}</AppShell> : <PublicShell>{children}</PublicShell>;
}
