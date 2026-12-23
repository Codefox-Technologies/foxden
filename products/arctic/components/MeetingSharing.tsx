"use client";

import { Avatar } from "@brand/react/Avatar";
import { useCopy } from "@brand/react/copy";
import { useEffect, useId, useState } from "react";
import { LINK_SHARING_COPY, SHARE_GRANT_COPY } from "@codefox/shared/access";
import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { usePlayground } from "./Providers";
import { Checkbox } from "@brand/react/Choice";
import { Select } from "@brand/react/controls";
import { withBasePath } from "@codefox/shared/http/base-path";
import { toastError } from "@brand/react/Toaster";

type MemberOption = { id: string; name: string | null; email: string };

const labelClass =
  "mb-1.5 block font-mono text-xs uppercase tracking-widest text-muted-foreground";
const inputClass =
  "w-full rounded-md border border-border bg-surface-2 px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
const btnClass =
  "fx-press rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50";

export function PeopleShareZone({
  meetingId: _meetingId,
  sharedWith,
  onSetShares,
}: {
  meetingId: string;
  sharedWith: string[];
  onSetShares: (next: string[]) => void;
}) {
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [value, setValue] = useState("");
  const listId = useId();

  useEffect(() => {
    let live = true;
    fetch("/api/org-members")
      .then((r) => (r.ok ? r.json() : { members: [] }))
      .then((d) => {
        if (live) setMembers(d.members ?? []);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const sharedSet = new Set(sharedWith.map((e) => e.toLowerCase()));
  const pickable = members.filter((m) => !sharedSet.has(m.email.toLowerCase()));
  const nameOf = (email: string) =>
    members.find((m) => m.email.toLowerCase() === email.toLowerCase())?.name ?? null;

  const typed = value.trim().toLowerCase();
  const typedValid = isEmailAddress(typed);
  const typedIsMember = members.some((m) => m.email.toLowerCase() === typed);

  function add(e: React.FormEvent) {
    e.preventDefault();
    if (!typedValid) return;
    if (!sharedSet.has(typed)) onSetShares([...sharedWith, typed]);
    setValue("");
  }

  function remove(email: string) {
    onSetShares(sharedWith.filter((e) => e.toLowerCase() !== email.toLowerCase()));
  }

  return (
    <div className="px-0.5">
      <span className={labelClass}>{SHARE_GRANT_COPY.title}</span>
      <p className="mb-2 text-xs leading-snug text-muted">{SHARE_GRANT_COPY.readerNote.arctic}</p>

      {sharedWith.length === 0 && (
        <p className="mb-2 text-xs leading-snug text-muted">{SHARE_GRANT_COPY.empty}</p>
      )}
      {sharedWith.length > 0 && (
        <ul className="mb-2 flex flex-col gap-1">
          {sharedWith.map((email) => (
            <li
              key={email}
              className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-2 py-1 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Avatar name={nameOf(email) ?? email} size="xs" />
                <span className="min-w-0 truncate">
                  {nameOf(email) ? `${nameOf(email)}, ${email}` : email}
                </span>
              </span>
              <button
                type="button"
                onClick={() => remove(email)}
                className="fx-press shrink-0 rounded px-1 text-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                &times;
                <span className="sr-only">
                  {" "}
                  {SHARE_GRANT_COPY.remove} {email}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={add} className="flex items-center gap-1.5">
        <input
          type="text"
          list={listId}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={SHARE_GRANT_COPY.addPlaceholder}
          aria-label={SHARE_GRANT_COPY.addLabel}
          autoComplete="off"
          className={inputClass}
        />
        <datalist id={listId}>
          {pickable.map((m) => (
            <option key={m.id} value={m.email}>
              {m.name ? `${m.name}, ${m.email}` : m.email}
            </option>
          ))}
        </datalist>
        <button type="submit" className={btnClass} disabled={!typedValid}>
          {SHARE_GRANT_COPY.add}
        </button>
      </form>
      {typedValid && !typedIsMember && (
        <p className="mt-1.5 text-xs leading-snug text-muted">
          {SHARE_GRANT_COPY.inviteHint}
        </p>
      )}
    </div>
  );
}

const DAY_MS = 86_400_000;
const EXPIRY_PRESETS = [
  { label: LINK_SHARING_COPY.noExpiry, value: "never", days: null as number | null },
  { label: "7 days", value: "7", days: 7 },
  { label: "30 days", value: "30", days: 30 },
];

type Link = { token: string; expiresAt: number | null; forClients?: boolean };

/** No public link on the playground (lib/playground.ts): the zone is not drawn, and the API refuses it anyway. */
export function LinkShareZone({ meetingId, onlyYou = false }: { meetingId: string; onlyYou?: boolean }) {
  const playground = usePlayground();
  return playground ? null : <PublicLinkZone meetingId={meetingId} onlyYou={onlyYou} />;
}

function PublicLinkZone({ meetingId, onlyYou }: { meetingId: string; onlyYou: boolean }) {
  // undefined = still loading; null = no live link; object = live link.
  const [link, setLink] = useState<Link | null | undefined>(undefined);
  // The server says what a live link lets its holder do on this box (lib/edge-gate.ts): the sheet only prints it.
  const [note, setNote] = useState<string>(LINK_SHARING_COPY.anyoneNote);
  // People from outside who were invited, when the owner may also show it on their client page (lib/client-door.ts).
  const [clients, setClients] = useState<string[]>([]);
  const [origin, setOrigin] = useState("");
  const { status: copiedStatus, copy: copyToClipboard } = useCopy();
  const copied = copiedStatus === "copied";
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    let live = true;
    fetch(`/api/meetings/${meetingId}/link`)
      .then((r) => (r.ok ? r.json() : { link: null }))
      .then((d) => {
        if (!live) return;
        setLink(d.link ?? null);
        if (typeof d.note === "string") setNote(d.note);
        if (Array.isArray(d.clients)) setClients(d.clients);
      })
      .catch(() => {
        if (live) setLink(null);
      });
    return () => {
      live = false;
    };
  }, [meetingId]);

  const url = link ? `${origin}${withBasePath(`/s/${link.token}`)}` : "";

  async function create() {
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/link`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).catch(() => null);
    const d = (await r?.json().catch(() => ({}))) ?? {};
    if (r?.ok) setLink(d.link ?? null);
    else toastError("Could not create the link", d.error ?? (r ? r.statusText : "Could not reach the server."));
    setBusy(false);
  }

  async function revoke() {
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/link`, { method: "DELETE" }).catch(() => null);
    // A failed revoke must say so: the link still works.
    if (r?.ok) setLink(null);
    else toastError("The link still works", r ? r.statusText : "Could not reach the server.");
    setBusy(false);
  }

  async function changeExpiry(days: number | null) {
    const iso = days == null ? null : new Date(Date.now() + days * DAY_MS).toISOString();
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/link`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expiresAt: iso }),
    }).catch(() => null);
    if (!r?.ok) toastError("Could not change when the link expires", r ? r.statusText : "Could not reach the server.");
    else setLink((prev) => (prev ? { ...prev, expiresAt: iso ? Date.parse(iso) : null } : prev));
    setBusy(false);
  }

  async function showClients(on: boolean) {
    setBusy(true);
    const r = await fetch(`/api/meetings/${meetingId}/link`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ forClients: on }),
    }).catch(() => null);
    if (r?.ok) setLink((prev) => (prev ? { ...prev, forClients: on } : prev));
    else toastError(on ? "Could not show it to them" : "They can still see it", r ? r.statusText : "Could not reach the server.");
    setBusy(false);
  }

  async function copy() {
    await copyToClipboard(url);
  }

  if (link === undefined) return null; // Do not flash "off" before the load lands.

  const expiresText =
    !link || link.expiresAt == null
      ? LINK_SHARING_COPY.noExpiry
      : new Date(link.expiresAt).toLocaleDateString("en-US", { dateStyle: "medium" });

  return (
    <div className="px-0.5">
      <span className={labelClass}>{LINK_SHARING_COPY.title}</span>
      {!link ? (
        <>
          <p className="mb-2 text-xs leading-snug text-muted">{LINK_SHARING_COPY.off}</p>
          <button type="button" className={btnClass} disabled={busy} onClick={create}>
            {LINK_SHARING_COPY.enable}
          </button>
        </>
      ) : (
        <>
          <p className="mb-2 text-xs leading-snug text-muted">{note}</p>
          {/* The level above reads "Only you", and the screen does not learn of a live link until this zone opens. */}
          {onlyYou && (
            <p className="mb-2 text-xs leading-snug text-foreground">
              This meeting is at Only you, but anyone with this link can still open it. Revoke the link to close that.
            </p>
          )}
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              aria-label={LINK_SHARING_COPY.title}
              className={`${inputClass} font-mono text-xs`}
            />
            <button type="button" className={btnClass} disabled={busy} onClick={copy}>
              {copied ? LINK_SHARING_COPY.copied : LINK_SHARING_COPY.copy}
            </button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted">
              {LINK_SHARING_COPY.expiryLabel}
              <Select
                // Native on purpose; padding-right belongs to the shared chevron.
                className="w-auto min-h-0 rounded-md border-border bg-surface-2 py-1.5 pl-2.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                disabled={busy}
                value=""
                onChange={(e) => {
                  const preset = EXPIRY_PRESETS.find((p) => p.value === e.target.value);
                  if (preset) changeExpiry(preset.days);
                }}
              >
                <option value="">{expiresText}</option>
                {EXPIRY_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </label>
            <button
              type="button"
              className="fx-press rounded-md px-2 py-1.5 text-xs font-medium text-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
              disabled={busy}
              onClick={revoke}
            >
              {LINK_SHARING_COPY.revoke}
            </button>
          </div>
          {(clients.length > 0 || link.forClients) && (
            <Checkbox
              className="mt-2 text-xs"
              checked={!!link.forClients}
              disabled={busy}
              onChange={(e) => void showClients(e.target.checked)}
              label={clients.length ? `Also show it to ${clients.length > 3 ? `the ${clients.length} people from outside who were invited` : clients.join(", ")}` : "Also show it to the clients who were invited"}
              description="On the page they sign in to, once somebody has let them in from Customers. They get no email about it."
            />
          )}
        </>
      )}
    </div>
  );
}
