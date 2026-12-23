"use client";
import { useEffect, useRef, useState } from "react";
import { CalendarClock, CalendarX, Lock } from "lucide-react";
import { Button, buttonClass, Field, Input } from "@brand/react/controls";
import { useConfirm } from "@brand/react/Dialog";
import { SkeletonCard } from "@brand/react/Skeleton";
import { toast, toastError } from "@brand/react/Toaster";
import { api, type CalendarStatus } from "@/lib/api";
import {
  AUTO_SHARE_RULES,
  AUTO_SHARE_RULE_META,
  CALENDAR_PROVIDERS,
  CALENDAR_PROVIDER_META,
  type AutoShareRule,
} from "@/lib/types";
import { formatRelativeTime } from "@codefox/shared/format";
import { cn, orgLabelFrom } from "@/lib/utils";
import { useSession } from "next-auth/react";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { useBrand, usePlayground } from "@/components/Providers";
import { withBasePath } from "@codefox/shared/http/base-path";

export function CalendarPanel() {
  const brand = useBrand();
  const { data: session } = useSession();
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const confirm = useConfirm();

  const orgLabel = orgLabelFrom(session?.user?.email, session?.user?.orgId, brand.orgName, Boolean(usePlayground()));

  const load = () =>
    fetch("/api/calendar", { cache: "no-store" })
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus(null))
      .finally(() => setLoaded(true));

  useEffect(() => {
    load();
  }, []);

  // Not a provider's name: until the status lands we do not know which one it is.
  if (!loaded) {
    return <SkeletonCard lines={2} />;
  }

  // No OAuth client on this install: the calendar link needs none, so it is the way in.
  if (!status) {
    return (
      <SettingsGroup title="Calendar connection" className="mb-8 last:mb-0">
        <CalendarLinkForm onConnected={load} />
      </SettingsGroup>
    );
  }

  const rulesDisabled = !status.connected;

  const selectShareRule = async (rule: AutoShareRule) => {
    if (!status.connected || rule === status.autoShareRule) return;
    const prev = status.autoShareRule;
    setStatus({ ...status, autoShareRule: rule });
    setShareBusy(true);
    try {
      await api.setAutoShareRule(rule);
    } catch {
      setStatus((s) => (s && s.autoShareRule === rule ? { ...s, autoShareRule: prev } : s));
      toast("Couldn't update sharing. Try again.", { tone: "danger" });
    } finally {
      setShareBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await fetch("/api/calendar/disconnect", { method: "POST" });
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!status.connected) {
    // A payload without `providers` comes from an older, Google-only build during a deploy.
    const offered = CALENDAR_PROVIDERS.filter((p) => status.providers?.[p] ?? p === "google");
    // A card with no rows looks broken, so say which setting is missing.
    return (
      <SettingsGroup
        title="Calendar connection"
        description="Connect a calendar to see your upcoming meetings. Then choose which meetings the notetaker should join automatically."
        className="mb-8 last:mb-0"
      >
        {offered.map((p) => (
          <SettingsRow
            key={p}
            href={withBasePath(`/api/calendar/connect?provider=${p}`)}
            icon={<CalendarClock className="h-4 w-4" />}
            label={`Connect ${CALENDAR_PROVIDER_META[p].label}`}
            hint={CALENDAR_PROVIDER_META[p].description}
          />
        ))}
        <CalendarLinkForm onConnected={load} />
      </SettingsGroup>
    );
  }

  return (
    <>
      <SettingsGroup
        title={status.provider ? CALENDAR_PROVIDER_META[status.provider].label : "Calendar"}
        description={
          status.needsReconnect
            ? "Nothing syncs until you reconnect. The meetings already here stay."
            : status.managed
            ? "Connected by your organization. Meetings import automatically; the rule below decides who sees them."
            : "Connected. Meetings import automatically; the rule below decides who sees them."
        }
        className="mb-8 last:mb-0"
      >
        {status.provider === "ics" && status.needsReconnect && (
          <>
            <SettingsRow
              icon={<CalendarX className="h-4 w-4 text-danger" />}
              label="This calendar link stopped working"
              hint="The provider no longer serves it, usually because the private address was reset or unpublished. Sync is paused until you paste a fresh one."
            />
            <CalendarLinkForm onConnected={load} />
          </>
        )}
        {status.provider !== "ics" && status.needsReconnect && (
          <SettingsRow
            icon={<CalendarX className="h-4 w-4 text-danger" />}
            label="Your calendar stopped syncing"
            hint="Access was withdrawn, ran out, or was never given to the calendar."
          >
            <a href={withBasePath(status.reconnectUrl ?? "/api/calendar/connect")} className={buttonClass({ variant: "primary", size: "sm" })}>
              Reconnect
            </a>
          </SettingsRow>
        )}
        <SettingsRow
          icon={<CalendarClock className={cn("h-4 w-4", status.needsReconnect || status.unreadSince ? "text-muted-foreground" : "text-success")} />}
          label={status.needsReconnect ? "Calendar" : status.unreadSince ? "Calendar not answering" : "Calendar connected"}
          hint={
            status.unreadSince
              ? `${status.googleEmail}. Last read ${formatRelativeTime(status.unreadSince)}; still trying every minute.`
              : status.googleEmail
          }
        >
          <Button
            variant="ghost"
            size="sm"
            loading={busy}
            onClick={async () => {
              const ok = status.managed
                ? await confirm({
                    title: "Turn off your calendar?",
                    message: "Your meetings stop appearing here. You can turn it back on from this page.",
                    confirmLabel: "Turn off",
                  })
                : await confirm({ title: "Disconnect your calendar?", confirmLabel: "Disconnect" });
              if (ok) void disconnect();
            }}
          >
            {status.managed ? "Turn off" : "Disconnect"}
          </Button>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="Who imported meetings are for"
        description={
          status.authConfigured
            ? `A shared meeting can be read by everyone at ${orgLabel || "your organization"}. This applies to meetings imported from now on; nothing already recorded changes.`
            : undefined
        }
        className="mb-8 last:mb-0"
      >
        {status.authConfigured ? (
          <RuleRadioGroup
            ariaLabel="Auto-share rule"
            rules={AUTO_SHARE_RULES}
            meta={AUTO_SHARE_RULE_META}
            value={status.autoShareRule ?? null}
            disabled={rulesDisabled}
            busy={shareBusy}
            onSelect={selectShareRule}
          />
        ) : (
          /* There is nobody else to share with. */
          <SettingsRow
            icon={<Lock className="h-4 w-4" />}
            label="Only you can see these meetings"
            hint="This install has no other accounts, so there is nobody to share with."
          />
        )}
      </SettingsGroup>
    </>
  );
}

/**
 * `value` is null before an answer: no row is checked and the first row takes the tab stop, or the keyboard
 * cannot reach the group.
 */
function RuleRadioGroup<T extends string>({
  ariaLabel,
  rules,
  meta,
  value,
  disabled,
  busy,
  onSelect,
}: {
  ariaLabel: string;
  rules: readonly T[];
  meta: Record<T, { label: string; description: string }>;
  value: T | null;
  disabled: boolean;
  busy: boolean;
  onSelect: (rule: T) => void;
}) {
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});

  /**
   * Moving focus also selects (the WAI-ARIA radio group). With nothing selected the two directions start at
   * opposite ends.
   */
  const cycle = (dir: 1 | -1) => {
    if (disabled) return;
    const idx = value === null ? -1 : rules.indexOf(value);
    const next =
      idx < 0
        ? rules[dir === 1 ? 0 : rules.length - 1]
        : rules[(idx + dir + rules.length) % rules.length];
    onSelect(next);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      className="divide-y divide-border"
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowRight") {
          e.preventDefault();
          cycle(1);
        } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
          e.preventDefault();
          cycle(-1);
        }
      }}
    >
      {rules.map((rule, i) => {
        const rowMeta = meta[rule];
        const selected = value === rule;
        return (
          <button
            key={rule}
            ref={(el) => {
              refs.current[rule] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (value === null && i === 0) ? 0 : -1}
            disabled={disabled}
            onClick={() => onSelect(rule)}
            className={cn(
              "fx-press flex w-full items-start gap-3 px-4 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60",
              selected ? "bg-accent-soft" : "hover:bg-surface-2"
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                // `--muted-foreground`, not `--border-strong`, which is about 1.5:1 and invisible: a radio's boundary needs
                // 3:1 (WCAG 1.4.11).
                "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                selected ? "border-accent bg-accent" : "border-muted-foreground"
              )}
            >
              {selected && <span className="h-1.5 w-1.5 rounded-full bg-accent-foreground" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-foreground">{rowMeta.label}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                {rowMeta.description}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Needs no OAuth client, so it is offered on every install. */
function CalendarLinkForm({ onConnected }: { onConnected: () => unknown }) {
  const playground = Boolean(usePlayground());
  const brand = useBrand();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/calendar/connect-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const body = (await r.json().catch(() => ({}))) as { error?: string; upcoming?: number; withLink?: number };
      if (!r.ok) {
        setError(body.error ?? "That link could not be connected.");
        toastError("That link could not be connected", body.error ?? r.statusText);
        return;
      }
      setUrl("");
      const upcoming = body.upcoming ?? 0;
      toast(
        `Calendar connected. ${upcoming} event${upcoming === 1 ? "" : "s"} in the next 7 days` +
          (body.withLink === undefined ? "." : `, ${body.withLink} with a meeting link ${brand.name} can join.`),
        { tone: "success" },
      );
      await onConnected();
    } catch (e) {
      setError("Could not reach the server.");
      toastError("That link could not be connected", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="px-4 py-3.5">
      <p className="text-sm font-medium text-foreground">Add a calendar by link</p>
      <p className="fx-hint mt-0.5">No Google or Microsoft sign-in needed. Paste your calendar&apos;s private iCal address.</p>
      <form onSubmit={submit} className="mt-2 flex flex-wrap items-end gap-2">
        <Field className="min-w-[16rem] flex-1" label="Private iCal address">
          <Input
            type="url"
            required
            autoComplete="off"
            placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <Button type="submit" size="sm" loading={busy}>
          Connect
        </Button>
      </form>
      <details className="fx-hint mt-2">
        <summary className="cursor-pointer">Where to find the address</summary>
        <p className="mt-1">
          In Google Calendar open Settings, your calendar, then copy &quot;Secret address in iCal format&quot;. In
          Outlook, publish your calendar and copy the ICS link. Anyone with this link can read your calendar, so it is
          stored encrypted and never shown again.
          {!playground && " If the option is missing, your organization may have turned it off (Google Workspace and Microsoft 365 both allow that)."}
        </p>
      </details>
      {error && <p role="alert" className="mt-1.5 text-xs text-danger">{error}</p>}
    </div>
  );
}
