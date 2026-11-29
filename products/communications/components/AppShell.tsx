"use client";
import { usePathname, useRouter } from "next/navigation";
import "./knowledge/knowledge.css";
import { Bug, Link2, LogOut } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { accountChip } from "@codefox/shared/access";
import { ProductRail } from "@/packages/brand/react/ProductRail";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { goToLetters, isMac } from "@/packages/brand/react/keys";
import { everywhere } from "@/packages/brand/react/shortcuts";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { copyText } from "@/packages/brand/react/copy";
import type { StaffWorkspace } from "@/lib/client/types";
import { destinations, screenName, SIGN_OUT_ACTION, type DestinationKey } from "@/lib/client/navigation";
import { api, write } from "@/lib/client/api";
import { SuiteKeys } from "@/packages/brand/react/CommandPalette";
import { useCulpeoPalette, type PaletteCommand, type PaletteScope } from "./CommandPalette";
import { NotificationBell } from "./NotificationBell";
import { INBOX_SHORTCUTS } from "@/lib/client/shortcuts";
import { toast, toastError, Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";

/** The rail's rows wear the library's icons, at the rail's one size (ProductRail). */
const ICONS: Record<DestinationKey, IconName> = {
  inbox: "inbox",
  overview: "gauge",
  people: "users",
  knowledge: "book-open",
  channels: "messages-square",
  settings: "settings",
  about: "info",
};

/** Help's line for each screen: what it shows, in its own words. */
const ABOUT: Record<DestinationKey, string> = {
  inbox: "Every conversation from the website chat and the channels you connect, newest waiting first. Open one to reply, add a note for your team, assign it or resolve it.",
  overview: "How the inboxes are doing: what is waiting, how fast people answer, and what the agent handled on its own.",
  people: "Who is answering: each teammate's open conversations and replies, and the agent's share beside them.",
  knowledge: "The sources the agent answers from. A source is a draft until a manager publishes a version of it.",
  channels: "How customers reach you: each channel's address, who it reaches, and whether the agent answers there.",
  settings: "The website widget, the connectors, your team's access and data export, for people who can manage Culpeo.",
  about: "What Culpeo is and how it works.",
};

export async function copyLink(href: string, what: string) {
  const ok = await copyText(new URL(href, location.href).toString());
  toast(ok ? `Link to ${what} copied.` : "Could not reach the clipboard.", { tone: ok ? "success" : "danger" });
}

/**
 * The staff shell. The chrome (rail, lockup, switcher, bell, search, g letters,
 * Report a bug and Help, collapse, phone drawer, account block) is the suite's
 * `ProductRail`, drawn the same in every product; what is Culpeo's here is the
 * destinations, its bell, its Help text and how signing out works.
 */
export function AppShell({
  workspace,
  palette: scope = {},
  children,
}: {
  workspace: StaffWorkspace;
  // What the page lends the ⌘K palette: its list, open conversation, actions.
  palette?: PaletteScope;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { role } = workspace.user;
  const [busy, setBusy] = useState(false);
  const [bugReports, setBugReports] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    // Only when this instance is wired to Pulse: the relay refuses regardless,
    // but a button that 503s is worse than no button.
    api<{ configured: boolean }>("/bug-report")
      .then((result) => setBugReports(result.configured))
      .catch(() => setBugReports(false));
  }, []);
  async function logout() {
    setBusy(true);
    try {
      const out = await write<{ loggedOut: boolean; next?: string }>("/auth/logout", {}, "POST", {
        "X-Communications-User": workspace.user.id,
      });
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith("communications:staff:"))
        .forEach((key) => sessionStorage.removeItem(key));
      // The route says where: Admin's end-session for a Codefox session (signing this browser out of every
      // product), else the signed-out page. Never a bare /login: with Codefox on, that page goes straight to Admin.
      location.assign(out.next ?? "/login?signed_out=1");
    } catch (error) {
      // Asked from the rail or ⌘K: a line at the head of the page was out of sight of both.
      toastError("You are still signed in.", error);
      setBusy(false);
    }
  }
  const confirm = useConfirm();
  function askSignOut() {
    void confirm({
      title: "Sign out?",
      message: "You’ll need to sign back in to reach your inbox.",
      confirmLabel: "Sign out",
    }).then((ok) => {
      if (ok) void logout();
    });
  }
  // The rail signs out through a plain form POST. Culpeo's logout is a JSON
  // call guarded by the session header, and it clears this tab's staff drafts,
  // so the submit is caught here, confirmed, and sent the way the route expects.
  function interceptSignOut(event: FormEvent<HTMLDivElement>) {
    const form = event.target as HTMLFormElement;
    if (form.getAttribute("action") !== SIGN_OUT_ACTION) return;
    event.preventDefault();
    if (busy) return;
    askSignOut();
  }

  const pages = destinations(role, pathname);
  // ⌘K, ?, / and the g jumps are the suite's (SuiteKeys, below); [ is the rail's.
  const general = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "general:copy-page",
        group: "General",
        label: "Copy link to this page",
        icon: Link2,
        search: ["share url clipboard"],
        run: () => void copyLink(location.href, "this page"),
      },
      ...(bugReports
        ? [
            {
              id: "general:bug",
              group: "General" as const,
              label: "Report a bug",
              icon: Bug,
              search: ["feedback problem issue broken"],
              run: () => document.querySelector<HTMLButtonElement>(".fxbug-trigger")?.click(),
            },
          ]
        : []),
      {
        id: "general:sign-out",
        group: "General",
        label: "Sign out",
        hint: workspace.user.email,
        icon: LogOut,
        search: ["log out logout leave account"],
        run: askSignOut,
      },
    ],
    [bugReports, workspace.user.email],
  );
  const openConversation =
    scope.openConversation ?? ((id: string) => router.push(`/inbox?conversation=${encodeURIComponent(id)}`));
  const palette = useCulpeoPalette(workspace, scope, openConversation, general);
  // The sheet Help shows: the suite's keys with the rail's g letters, then the inbox's own.
  const shortcuts = useMemo(
    // Label and href only: `goToLetters` reads a row's `key` as its letter, and a destination's key is its id.
    () => [everywhere(goToLetters(pages.map(({ href, label }) => ({ href, label }))), { mac: isMac() }), INBOX_SHORTCUTS],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pages.map((page) => page.href).join()],
  );
  const here = pages.find((page) => page.active)?.key;

  return (
    <div className="fx-shell" onSubmitCapture={interceptSignOut}>
      <ProductRail
        app="communications"
        home="/inbox"
        groups={[{ items: pages.map(({ key, href, label, active }) => ({ href, label, active, icon: ICONS[key] })) }]}
        account={{
          email: workspace.user.email,
          name: workspace.face?.name || workspace.user.name,
          image: workspace.face?.image ?? null,
          profileHref: workspace.face?.profileHref ?? null,
          role: accountChip(role, workspace.face?.owner === true),
          signOutAction: SIGN_OUT_ACTION,
        }}
        bell={(placement) => <NotificationBell userId={workspace.user.id} placement={placement} />}
        help={{
          about: <p>{here ? ABOUT[here] : ABOUT.inbox}</p>,
          shortcuts,
          docs: null,
          open: helpOpen,
          onOpenChange: setHelpOpen,
        }}
        // Only when this instance is wired to Pulse (the effect above).
        bugReport={bugReports ? { route: screenName(role, pathname) } : undefined}
      />
      <main className="fx-shell-main">
        {children}
      </main>
      {/* At the top: the inbox's composer owns the bottom edge, and a toast
          stacked there sat over Send, the thing people press next. */}
      <Toaster placement="top" />
      {/* The shell only mounts for a signed-in operator (WorkspaceGate), so the banner has no `enabled` to wait on. */}
      <UpdateBanner product="culpeo" app="communications" healthUrl="/api/healthz" />
      <SuiteKeys
        {...palette}
        destinations={pages.map(({ key, href, label, active }) => ({ href, label, active, icon: <Icon name={ICONS[key]} size={16} /> }))}
        shortcuts={[INBOX_SHORTCUTS]}
        onHelp={() => setHelpOpen(true)}
        navigate={(href) => router.push(href)}
      />
    </div>
  );
}
