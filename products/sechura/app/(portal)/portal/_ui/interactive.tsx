"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { toast } from "@/packages/brand/react/Toaster";
import { followAction, markReadAction, type PortalActionState } from "../(in)/actions";
import { IconBell } from "./icons";

/** Following only decides what the client is told about; nothing else follows from it. */
export function FollowButton({ recordId, following }: { recordId: string; following: boolean }) {
  return (
    <ActionForm<PortalActionState> action={followAction} errorClassName="px-error" onSuccess={(s) => s.notice && toast(s.notice, { tone: "success" })}>
      <input type="hidden" name="recordId" value={recordId} />
      <input type="hidden" name="follow" value={following ? "0" : "1"} />
      <SubmitButton className={`fx-btn px-follow${following ? " px-follow-on" : ""}`} pendingLabel={following ? "Unfollowing…" : "Following…"}>
        <span aria-hidden="true" style={{ display: "inline-flex" }}><IconBell /></span>
        <span>{following ? "Following" : "Follow"}</span>
      </SubmitButton>
    </ActionForm>
  );
}

/**
 * Opening a record the contact was told about marks its messages read, once, after the page has drawn (the
 * page still shows them as new this time).
 */
export function MarkRead({ recordId }: { recordId: string }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const f = new FormData();
    f.set("recordId", recordId);
    void markReadAction({}, f);
  }, [recordId]);
  return null;
}

export function MarkAllRead() {
  return (
    <ActionForm<PortalActionState> action={markReadAction} errorClassName="px-error">
      <SubmitButton className="fx-btn fx-btn-sm" pendingLabel="Marking…">Mark all as read</SubmitButton>
    </ActionForm>
  );
}

export interface NavItem { href: string; label: string; badge?: number; badgeLabel?: string; icon?: ReactNode; exact?: boolean }

export function NavLinks({ items, className }: { items: NavItem[]; className: string }) {
  const path = usePathname() ?? "";
  const current = (i: NavItem) => (i.exact ? path === i.href : path === i.href || path.startsWith(`${i.href}/`));
  const nav = useRef<HTMLElement>(null);
  // The phone strip scrolls sideways; the section you're in is brought into it, never left off the edge.
  useEffect(() => {
    const el = nav.current;
    const cur = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !cur || el.scrollWidth <= el.clientWidth) return;
    el.scrollLeft += cur.getBoundingClientRect().left - el.getBoundingClientRect().left - (el.clientWidth - cur.offsetWidth) / 2;
  }, [path]);
  return (
    <nav ref={nav} className={className} aria-label="Portal">
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={current(i) ? "page" : undefined}>
          {i.icon}{i.label}{i.badge ? <span className="px-badge" aria-label={`${i.badge} ${i.badgeLabel ?? "waiting"}`}>{i.badge}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

export function AccountMenu({ name, email, account, initials }: { name: string; email: string; account: string; initials: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        menu.querySelector("summary")?.focus();
      } else if (menu.contains(e.target as Node)) return;
      menu.open = false;
      setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <details ref={ref} className="px-me" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary aria-label={`Your account: ${name}`}><span className="px-avatar px-avatar-lg" aria-hidden="true">{initials}</span></summary>
      <div className="px-me-menu">
        <div className="px-me-who"><strong>{name}</strong><span>{email}</span><span>{account}</span></div>
        <a href="/portal/login/account">Your sign-in</a>
        <form method="post" action="/portal/login/logout"><button type="submit">Sign out</button></form>
      </div>
    </details>
  );
}
