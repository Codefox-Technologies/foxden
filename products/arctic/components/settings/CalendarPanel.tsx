"use client";
import { featureScopes, grantedFeatures } from "@codefox/shared/integrations/scopes";
import { useEffect, useRef, useState } from "react";
import { CalendarClock, CalendarX, Images, Lock } from "lucide-react";
import { Button, Chip, Field, Input } from "@brand/react/controls";
import { useConfirm } from "@brand/react/Dialog";
import { SkeletonCard } from "@brand/react/Skeleton";
import { toast, toastError } from "@brand/react/Toaster";
import { SyncButton } from "@/components/SyncButton";
import { api, type CalendarStatus } from "@/lib/api";
import {
  AUTO_SHARE_RULES,
  AUTO_SHARE_RULE_META,
  CALENDAR_PROVIDERS,
  CALENDAR_PROVIDER_META,
  type AutoShareRule,
} from "@/lib/types";
import { cn, orgLabelFrom } from "@/lib/utils";
import { useSession } from "next-auth/react";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { useBrand, usePlayground } from "@/components/Providers";
import { withBasePath } from "@codefox/shared/http/base-path";

const DIRECTORY_SCOPE = featureScopes("google", "directory")[0]!;

/**
 * Calendar: connect it, decide which meetings the bot joins, decide who those
 * meetings are visible to, and pull teammate photos.
 *
 * The rule pickers keep every bit of their previous keyboard and state
 * behavior verbatim — roving tabindex, arrow-key selection, the deliberate
 * refusal to set the native `disabled` attribute while a PATCH is in flight,
 * and the conditional revert that stops an older failure clobbering a newer
 * pick. What changed is only where they sit and how they read.
 */
export function CalendarPanel() {
  const brand = useBrand();
  const { data: session } = useSession();
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importState, setImportState] = useState({ busy: false, imported: false });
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

  // "Calendar", not a provider name: until the status lands we don't know
  // which provider this connection authenticates against, and the skeleton
  // must not promise one it may have to take back a frame later.
  if (!loaded) {
    return <SkeletonCard lines={2} />;
  }

  // No calendar provider is configured on this install, so there is nothing
  // here to connect to. Say so rather than rendering an empty section the user
  // can't act on. `oauthConfigured` is "at least one provider", so reaching
  // here means neither pair of client credentials is set.
  // No OAuth client on this install: the calendar link needs none, so it is
  // the way in rather than a dead end.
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

  const importFailed = () => {
    setImportState({ busy: false, imported: importState.imported });
    toast("Import failed. Try again.", { tone: "danger" });
  };

  const importPhotos = async () => {
    setImportState({ busy: true, imported: importState.imported });
    try {
      const resp = await fetch("/api/calendar/import-photos", { method: "POST" });
      if (resp.ok) {
        const body = (await resp.json()) as { imported: number };
        setImportState({ busy: false, imported: true });
        toast(`Imported ${body.imported} photo${body.imported === 1 ? "" : "s"}.`, { tone: "success" });
      } else if (resp.status === 403 && photoProvider) {
        // Back through the connection's OWN provider's consent: the other
        // provider's screen would, one connection per user, silently replace
        // this connection with one of its own.
        window.location.href = withBasePath(grantPhotosUrl);
      } else {
        importFailed();
      }
    } catch {
      importFailed();
    }
  };

  if (!status.connected) {
    // One row per configured provider. On an install that only set the Google
    // pair this is today's single row with today's copy — the picker exists
    // only where there is a choice. No "Choose a provider" heading above it:
    // two labelled rows in a card already read as a choice, and the Card's own
    // divider separates them.
    //
    // A payload with no `providers` at all is a tab left open across a rolling
    // deploy; the image that served it was Google-only, so read the absence
    // that way rather than rendering a card with no rows.
    const offered = CALENDAR_PROVIDERS.filter((p) => status.providers?.[p] ?? p === "google");
    // An install that set neither OAuth pair has nothing to offer, and a Card
    // with no rows reads as a broken panel rather than as a missing setting —
    // the connect route would 400 anyway. Say which setting is absent: the
    // person who can fix it is the operator, and this is the screen they land
    // on when a colleague reports that the calendar "doesn't do anything".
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

  // Teammate photos read the connection's own directory: Google's People API,
  // or the Microsoft 365 directory through Graph. The capability is ABSENT on
  // an ICS feed, and on an organization-managed Microsoft calendar (whose
  // app-only grant is the tenant's, and which a personal consent would
  // replace), rather than disabled: a disabled control invites a click and
  // then explains a refusal.
  const photoProvider =
    status.provider === "google" ? "Google" : status.provider === "microsoft" && !status.managed ? "Microsoft" : null;
  const granted = status.grantedScopes ?? [];
  const hasPhotoScope =
    photoProvider === "Google"
      ? granted.includes(DIRECTORY_SCOPE)
      : photoProvider === "Microsoft" && grantedFeatures("microsoft", granted).includes("directory");
  const grantPhotosUrl = `/api/calendar/connect?${photoProvider === "Microsoft" ? "provider=microsoft&" : ""}extras=directory`;

  return (
    <>
      <SettingsGroup
        title={status.provider ? CALENDAR_PROVIDER_META[status.provider].label : "Calendar"}
        description={
          status.managed
            ? "Connected by your organization. Meetings import automatically; the rules below decide what happens to them."
            : "Connected. Meetings import automatically; the rules below decide what happens to them."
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
        <SettingsRow
          icon={<CalendarClock className="h-4 w-4 text-success" />}
          label="Calendar connected"
          hint={status.googleEmail}
        >
          {/* Quiet at rest: a rare destructive action earns its red at the confirm step. */}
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
        <SettingsRow
          label="Calendar sync"
          hint={`${brand.name} syncs on its own every minute. This is for when you can't wait.`}
        >
          <SyncButton variant="labeled" onSynced={load} />
        </SettingsRow>
        {photoProvider && (
          <SettingsRow
            label="Teammate photos"
            hint={
              hasPhotoScope
                ? `Pull profile pictures from your ${photoProvider} directory so attendees are recognisable at a glance.`
                : `Needs one extra permission from ${photoProvider} before ${brand.name} can read directory photos.`
            }
          >
            {hasPhotoScope ? (
              <Button size="sm" onClick={importPhotos} loading={importState.busy}>
                {!importState.busy && <Images className="h-3.5 w-3.5" />}
                {importState.imported ? "Refresh photos" : "Import photos"}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => {
                  window.location.href = withBasePath(grantPhotosUrl);
                }}
              >
                <Images className="h-3.5 w-3.5" />
                Grant access
              </Button>
            )}
          </SettingsRow>
        )}
      </SettingsGroup>

      {/* Which meetings the bot joins is the rail's Auto-join control, not a card here. */}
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
          /* Single-tenant install: there is no one else to share with, so the
             picker would be a control with no effect. */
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
 * The radio group both connection-level rules are picked with — one component
 * rather than two near-identical blocks, because the two sit next to each other
 * and have to stay indistinguishable, which is easier to guarantee than to
 * review twice.
 *
 * `value` is nullable for the sharing rule's unanswered state: no row is
 * checked, and the group's single tab stop falls to the first row (WAI-ARIA's
 * rule for a radio group with nothing selected — otherwise every row is
 * `tabIndex={-1}` and the keyboard can't reach the group at all).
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

  /** Arrow-key roving selection, per the WAI-ARIA radio-group pattern: moving
   *  focus also selects. From the unanswered state the two directions enter at
   *  opposite ends. */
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
        // Space selects the focused row for free — it's a native <button>.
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
                // The unselected ring is `--muted-foreground`, not
                // `--border-strong`: a radio's boundary is what tells you a
                // choice exists, so WCAG 1.4.11 wants 3:1 against the
                // surface. `--border-strong` measures 1.53:1 on dark and
                // 1.50:1 on light — it was drawing an invisible control.
                // `--muted-foreground` measures 5.09:1 / 5.19:1.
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

/**
 * Connect by private iCal address: needs no OAuth client, so it is offered on
 * every install, including a Cloud instance whose owner registered none.
 */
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
