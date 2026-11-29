"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { builtSentence, buildName, releasedLabel, shortSha, type BuildStamp } from "../../shared/src/updates/build-stamp";
import type { UpdatesStatus } from "../../shared/src/updates/status";
import type { UpdaterJournal, UpdaterState } from "../../shared/src/updates/updater-client";
import type { UpdateCheck } from "../../shared/src/updates/registry-check";
import { JOURNAL_WORDS, UPDATE_PROMISE } from "../../shared/src/updates/words";
import { Banner } from "./Notice";
import { Button, Chip } from "./controls";
import { Switch } from "./Choice";
import { useConfirm } from "./Dialog";
import { Loading, Skeleton } from "./Skeleton";
import { SettingsGroup, SettingsRow } from "./Frame";
import { Fox } from "./Fox";
import { safeLocal } from "./storage";
import { errorMessage } from "./toast-store";
import { bannerStep, seenKey, stampFromHealth } from "./update-state";
import { productMarkSrc } from "./product-marks";

/**
 * Updates, once for the whole suite: the notice a person sees after the install moves to a new build, and the
 * Settings section that says what is running and how to move it. Arctic wrote both first; every product now draws
 * these (AGENTS.md, "Versions and build numbers"). The wording lives in packages/shared/src/updates/build-stamp.ts
 * (`builtSentence`) and `tools/foxden` says the same sentence, so "version 0.2.0.139, released today at 11:45 AM" is
 * one string in the banner, in Settings and in `foxden status`.
 *
 * Needs css/updates.css (the banner) and css/kit.css (the settings rows) in the product's stylesheet.
 */

/* ------------------------------------------------------------------ the banner */

/** The product's own logo mark (`product-marks.ts`), or the suite fox for a product that has none. Never a monogram. */
export function UpdateMark({ app, size = 24 }: {
  /** The product's registry id (`recall`, `fennec`, `management` ...); a product with no mark gets the suite fox. */
  app?: string | null;
  /** Edge length in CSS pixels; defaults to 24, the banner's size. */
  size?: number;
}) {
  const src = productMarkSrc(app);
  if (!src) return <span className="fx-update-mark fx-update-mark-fox" aria-hidden="true"><Fox moment="empty" size={size} initiallyVisible /></span>;
  return <img className="fx-update-mark" src={src} alt="" aria-hidden="true" width={size} height={size} draggable={false} />;
}

export interface UpdateBannerProps {
  /** The product's registry id (`recall`, `fennec`, `management` ...): its real logo mark, or the fox when it has none. */
  app?: string | null;
  /** The product's name, for the remembered-build key (`arctic-seen-version`, which is the key Arctic always used). */
  product: string;
  /** Where the running build is read. `/api/health` on the product's own origin; Pulse web reads its API's. */
  healthUrl?: string;
  /** Hold the check until the person is signed in. */
  enabled?: boolean;
}

/** How long the banner stays when nobody points at it or focuses it. */
export const BANNER_MS = 15_000;

/**
 * "Updated to version 0.2.0.139, released today at 11:45 AM": shown once per new build per person, whether an admin
 * pressed Update now or automatic updates did it overnight. What changed is the git SHA the health body reports,
 * remembered per browser under `safeLocal`; the first visit only records it, because "updated" would be a false claim
 * to someone who has never seen this install. Dismissal is the same record, so it stays dismissed for that build.
 */
export function UpdateBanner({ app, product, healthUrl = "/api/health", enabled = true }: UpdateBannerProps) {
  const key = seenKey(product);
  const [stamp, setStamp] = useState<BuildStamp | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch(healthUrl, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        const found = stampFromHealth(body);
        if (cancelled || !found?.version) return;
        const step = bannerStep(safeLocal.get(key), found.version);
        if (step === "record") safeLocal.set(key, found.version);
        else if (step === "show") setStamp(found);
      })
      // Quiet on purpose: a background probe whose failure means only "no update known". The banner
      // announces a build that already landed; a health check that did not answer has nothing to
      // announce, and the page the person is on says its own failures.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, healthUrl, key]);

  // It goes by itself after BANNER_MS, as a dismissal (seen for this build), but never while it is pointed at or has the
  // focus: on a phone it lies over the top of the page, and it stayed there until closed (Library's soft-launch checks).
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!stamp || held) return;
    const timer = window.setTimeout(() => {
      if (stamp.version) safeLocal.set(key, stamp.version);
      setStamp(null);
    }, BANNER_MS);
    return () => window.clearTimeout(timer);
  }, [stamp, held, key]);

  if (!stamp) return null;
  const name = buildName(stamp);
  if (!name) return null;
  const released = releasedLabel(stamp.builtAt);

  const dismiss = () => {
    if (stamp.version) safeLocal.set(key, stamp.version);
    setStamp(null);
  };

  return (
    <div
      className="fx-update-banner"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setHeld(false)}
    >
      <Banner tone="plain" icon={<UpdateMark app={app} />} onDismiss={dismiss}>
        {/* The SHA is what a bug report needs, so it stays reachable on hover rather than taking the space. */}
        <span title={stamp.version ?? undefined}>
          Updated to {name}
          {released && <span className="fx-update-released">, released {released}</span>}
        </span>
      </Banner>
    </div>
  );
}

/* ------------------------------------------------------------------ the settings section */

type Journal = UpdaterJournal;
type JournalState = UpdaterState;

// A sequence is "running" for as long as the sidecar has work in flight: it keeps the panel polling.
const NON_TERMINAL: JournalState[] = ["starting", "pulling", "snapshotting", "applying", "verifying", "rolling-back", "restoring-db"];
// Nothing is running, but the outcome is still worth showing to whoever started it.
const RECENTLY_TERMINAL: JournalState[] = ["succeeded", "rolled-back", "rollback-failed", "interrupted", "failed"];

const STEP_LABEL: Partial<Record<JournalState, string>> = Object.fromEntries(
  (["starting", "pulling", "snapshotting", "applying", "verifying", "rolling-back", "restoring-db"] as const).map((state) => [state, JOURNAL_WORDS[state].label]),
);

/**
 * A finished sequence only describes this box while it still runs one of the two builds that sequence was about. Once
 * something else moved the install on (a CI deploy, `foxden update`, a hand-run `compose up`) the journal is history.
 */
function currentJournal(check: UpdateCheck, journal: Journal | null): Journal | null {
  if (!journal || !RECENTLY_TERMINAL.includes(journal.state)) return journal;
  const running = "running" in check ? check.running : null;
  if (!running) return journal;
  return running === journal.tag || running === journal.prevTag ? journal : null;
}

export interface UpdatesPanelProps {
  /** The product's admin route (`GET` status, `POST` apply, `PATCH` the switch). */
  endpoint?: string;
  /** What a restart costs, said beside the automatic-updates switch ("drops the notetaker from any call in progress"). */
  restartWarning?: string;
  /** The variable that turns the registry check off. Set: the "checks are off" row is drawn (without naming the variable). Omitted: that row is not drawn. */
  checkOffVar?: string;
  /** The product's registry id, so the Version row wears its real logo mark (the fox when it has none). */
  app?: string | null;
  /** Kept so existing callers compile; nothing draws it, since the screen names no server variable. */
  secretVar?: string;
}

function RunningRow({ check, stamp, notesUrl, app }: { check: UpdateCheck; stamp: BuildStamp; notesUrl: string | null; app?: string | null }) {
  const running = stamp.version ?? ("running" in check ? check.running : null);
  if (running) {
    const name = buildName({ ...stamp, version: running });
    const released = releasedLabel(stamp.builtAt);
    return (
      <>
        <SettingsRow
          icon={<UpdateMark app={app} size={28} />}
          label={stamp.release ? "Version" : name ? name.charAt(0).toUpperCase() + name.slice(1) : "Running"}
          hint={released ? `Updated ${released}.` : "The build this box is serving right now."}
        >
          {/* A released build is named in words; the SHA stays on hover for a bug report. */}
          <span className="fx-settings-value" style={{ fontFamily: "var(--fx-font-mono, monospace)" }} title={running}>
            {stamp.release ?? shortSha(running)}
          </span>
        </SettingsRow>
        {notesUrl && <SettingsRow href={notesUrl} target="_blank" rel="noopener noreferrer" label="Release notes" hint="What changed in this build." />}
      </>
    );
  }
  // Why it cannot be compared is said once, on the Latest release row below.
  if (check.state === "unknown") return <SettingsRow label="Running" hint="The build this box is serving right now." />;
  return <SettingsRow label="Running" hint="Update checks are turned off, so this can't be compared." />;
}

function LatestRow({ check, stamp }: { check: UpdateCheck; stamp: BuildStamp }) {
  if (check.state === "current") {
    return (
      <SettingsRow label="Latest release" hint="This box is on the current build.">
        <Chip tone="success">Up to date</Chip>
      </SettingsRow>
    );
  }
  if (check.state === "available") {
    return (
      <SettingsRow label="Latest release" hint="A newer build is published.">
        <Chip tone="warning">Update ready</Chip>
      </SettingsRow>
    );
  }
  if (check.state === "unknown") {
    return (
      <SettingsRow label="Latest release" hint={check.error}>
        <Chip tone="warning">Couldn&apos;t check</Chip>
      </SettingsRow>
    );
  }
  if (check.state === "none") {
    return (
      <SettingsRow
        label="Latest release"
        hint={`This server cannot look for a newer build${stamp.release ? ` than ${stamp.release}` : ""} yet: the part that installs updates is not set up on it.`}
      >
        <Chip>Not checked</Chip>
      </SettingsRow>
    );
  }
  return (
    <SettingsRow label="Latest release" hint="Update checks are turned off for this install.">
      <Chip tone="warning">Checks off</Chip>
    </SettingsRow>
  );
}

function AutoRow({
  on,
  editable,
  configured,
  busy,
  error,
  restartWarning,
  onToggle,
}: {
  on: boolean;
  editable: boolean;
  configured: boolean;
  busy: boolean;
  error: string | null;
  restartWarning?: string;
  onToggle: () => void;
}) {
  // A person reads a state and who changes it, never a command to run (product owner).
  const hint = !configured
    ? "Not available on this server yet: the part that installs updates is not set up. Whoever looks after the server sets it up."
    : !editable
      ? on
        ? "On. The server checks every hour and installs a new release with a snapshot and rollback. Whoever looks after the server switches it."
        : "Off. New releases wait until whoever looks after the server installs them, or switches this on."
      : on
        ? `Checks every hour and installs a new release the same way Update now does, with a snapshot and rollback.${restartWarning ? ` ${restartWarning}` : ""}`
        : "New releases wait here until a manager installs them.";
  return (
    <>
      <SettingsRow label="Install updates automatically" hint={hint}>
        <Switch
          checked={on}
          aria-label="Install updates automatically"
          onCheckedChange={() => onToggle()}
          disabled={busy || !editable || (!configured && !on)}
        />
      </SettingsRow>
      {error && <SettingsRow label="Couldn't change automatic updates" hint={error} />}
    </>
  );
}

const VERSION_BLURB = "What this install is running, and what the current release is.";

const UPDATE_NOW = UPDATE_PROMISE;

function InstallBody({
  check,
  stamp,
  configured,
  journal,
  applying,
  applyError,
  onApply,
}: {
  check: UpdateCheck;
  stamp: BuildStamp;
  configured: boolean;
  journal: Journal | null;
  applying: boolean;
  applyError: string | null;
  onApply: () => void;
}) {
  const confirm = useConfirm();
  if (!configured) {
    // What is missing and who sets it up, never a command to copy (product owner).
    return (
      <SettingsRow
        label="Update from this page"
        hint="Not available on this server yet: the part that installs updates is not set up. Whoever looks after the server sets it up, and Update now appears here."
      />
    );
  }

  if (journal && NON_TERMINAL.includes(journal.state)) {
    return (
      <SettingsRow
        label={STEP_LABEL[journal.state] ?? journal.state}
        hint={journal.polls ? `Checked ${journal.polls} time${journal.polls === 1 ? "" : "s"} so far.` : "In progress."}
      >
        <Chip tone="warning">Updating</Chip>
      </SettingsRow>
    );
  }

  if (journal?.state === "succeeded") {
    const runningSha = "running" in check ? check.running : null;
    const sha = journal.tag ?? runningSha;
    // Name it by release only when the sequence landed on the build this process is running: a journal entry about
    // some other SHA has no number of its own, and borrowing this one would be a lie.
    const sentence = sha && sha === stamp.version ? builtSentence(stamp) : sha ? `build ${shortSha(sha)}` : null;
    return (
      <SettingsRow label={sentence ? `Updated to ${sentence}.` : "Updated."}>
        <Chip tone="success">Updated</Chip>
      </SettingsRow>
    );
  }

  if (journal?.state === "rolled-back") {
    return (
      <SettingsRow label={JOURNAL_WORDS["rolled-back"].label} hint={journal.error ?? "The update did not come up healthy, so this install was put back on the previous version."}>
        <Chip tone="warning">{JOURNAL_WORDS["rolled-back"].chip}</Chip>
      </SettingsRow>
    );
  }

  if (journal && RECENTLY_TERMINAL.includes(journal.state)) {
    const danger = journal.state === "rollback-failed";
    return (
      <>
        <SettingsRow
          label={JOURNAL_WORDS[journal.state].label}
          hint={journal.error ?? "Something went wrong and the sidecar didn't say what. This needs a human on the box."}
        >
          <Chip tone={danger ? "danger" : "warning"}>{JOURNAL_WORDS[journal.state].chip}</Chip>
        </SettingsRow>
        {journal.snapshotPath && <SettingsRow label="Database snapshot" hint={journal.snapshotPath} />}
        <SettingsRow
          label="Recovery"
          hint="Whoever looks after the server can see there what is running, whether it is healthy, and its logs. Restore the snapshot above if the database needs it."
        />
      </>
    );
  }

  return (
    <>
      <SettingsRow label="Update now" hint={UPDATE_NOW}>
        <Button
          size="sm"
          loading={applying}
          onClick={async () => {
            if (await confirm({ title: "Update now?", message: UPDATE_NOW, confirmLabel: "Yes, update" })) onApply();
          }}
        >
          Update now
        </Button>
      </SettingsRow>
      {applyError && <SettingsRow label="Couldn't start the update" hint={applyError} />}
      <SettingsRow label="Started elsewhere" hint="An update started on the server itself shows up on this page too, and one started here shows up there." />
    </>
  );
}

/**
 * Settings > Updates: the version this install runs, whether a newer one is out, and the automatic-updates switch.
 * Two independent halves, same as the route they read: the check (is a newer build published) and the sidecar journal
 * (is an update running, how did the last one go). Either may be missing without taking the other down. A product with
 * no sidecar still shows its version and says the server has no updater yet; one with a sidecar shows the switch read-only
 * (the sidecar's `.env` owns it) unless the product keeps the switch itself, as Arctic does. A status that would not load
 * says why, with Try again; a refresh that fails keeps the last answer and says it stopped.
 */
export function UpdatesPanel({ endpoint = "/api/settings/updates", app, restartWarning, checkOffVar }: UpdatesPanelProps) {
  const [data, setData] = useState<UpdatesStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Why the first read failed (the panel has nothing else to show), and why a later one did (it keeps the last answer).
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const load = useCallback(
    (initial: boolean) =>
      fetch(endpoint, { cache: "no-store" })
        .then(async (r) => {
          if (r.ok) return (await r.json()) as UpdatesStatus;
          const body = await r.json().catch(() => null);
          throw Object.assign(new Error(typeof body?.error === "string" ? body.error : ""), { status: r.status });
        })
        .then((b) => {
          setData(b);
          setLoadError(null);
          setStaleError(null);
          const state = b.updater.journal?.state;
          const running = !!state && NON_TERMINAL.includes(state);
          if (running && !timerRef.current) timerRef.current = setInterval(() => void load(false), 5000);
          else if (!running) stopPolling();
        })
        .catch((error: unknown) => {
          // A first read has nothing to fall back on; a later one keeps what it showed and says it has
          // stopped refreshing. The poll keeps asking: mid-update the app restarts, and the next poll gets it.
          if (initial) setLoadError(errorMessage(error));
          else setStaleError(errorMessage(error));
        })
        .finally(() => {
          if (initial) setLoaded(true);
        }),
    [endpoint, stopPolling],
  );

  useEffect(() => {
    void load(true);
    return () => stopPolling();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onApply = useCallback(async () => {
    if (!data || data.check.state !== "available") return;
    setApplying(true);
    setApplyError(null);
    try {
      const res = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tag: data.check.latest }) });
      if (res.status === 202) {
        await load(false);
        return;
      }
      const body = await res.json().catch(() => null);
      setApplyError((body?.error as string | undefined) ?? "Could not start the update.");
    } catch {
      setApplyError("Could not reach the server.");
    } finally {
      setApplying(false);
    }
  }, [data, endpoint, load]);

  const onToggleAuto = useCallback(async () => {
    if (!data) return;
    const next = !data.autoUpdate;
    setToggling(true);
    setToggleError(null);
    try {
      const res = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ autoUpdate: next }) });
      const body = await res.json().catch(() => null);
      if (res.ok) setData({ ...data, autoUpdate: next });
      else setToggleError((body?.error as string | undefined) ?? "Could not save.");
    } catch {
      setToggleError("Could not reach the server.");
    } finally {
      setToggling(false);
    }
  }, [data, endpoint]);

  // The wait wears the shape of what is coming (the group, its heading and its three rows), so the page under
  // it does not jump when the answer lands.
  if (!loaded) {
    return (
      <Loading label="Loading update status">
        <SettingsGroup title="Version" description={VERSION_BLURB}>
          <SettingsRow icon={<Skeleton width={28} height={28} />} label="Version" hint={<Skeleton width="14rem" />} />
          <SettingsRow label="Latest release" hint={<Skeleton width="12rem" />} />
          <SettingsRow label="Install updates automatically" hint={<Skeleton width="18rem" />} />
        </SettingsGroup>
      </Loading>
    );
  }

  if (!data) {
    return (
      <SettingsGroup title="Version" description={VERSION_BLURB}>
        <SettingsRow
          role="alert"
          tone="danger"
          label="Update status could not be loaded"
          hint={loadError ?? undefined}
          control={
            <Button
              size="sm"
              onClick={() => {
                setLoaded(false);
                void load(true);
              }}
            >
              Try again
            </Button>
          }
        />
      </SettingsGroup>
    );
  }

  const { check } = data;
  const updater = { ...data.updater, journal: currentJournal(check, data.updater.journal) };
  const showInstall =
    check.state === "available" || !!(updater.journal && (NON_TERMINAL.includes(updater.journal.state) || RECENTLY_TERMINAL.includes(updater.journal.state)));

  return (
    <>
      <SettingsGroup title="Version" description={VERSION_BLURB}>
        {staleError && (
          <SettingsRow
            role="status"
            label="Update status stopped refreshing"
            hint={`${staleError} During an update the app restarts, so this clears once it is back.`}
          />
        )}
        <RunningRow check={check} stamp={data.stamp} notesUrl={data.notesUrl} app={app} />
        <LatestRow check={check} stamp={data.stamp} />
        {check.state === "off" && checkOffVar && (
          <SettingsRow
            label="Automatic checks are off"
            hint="This install won’t notice when a new build ships: checking is turned off in this server’s settings."
          />
        )}
        {check.state !== "off" && (
          <AutoRow
            on={data.autoUpdate}
            editable={data.autoEditable}
            configured={updater.configured}
            busy={toggling}
            error={toggleError}
            restartWarning={restartWarning}
            onToggle={() => void onToggleAuto()}
          />
        )}
      </SettingsGroup>
      {showInstall && (
        <SettingsGroup title="Install this update">
          <InstallBody
            check={check}
            stamp={data.stamp}
            configured={updater.configured}
            journal={updater.journal}
            applying={applying}
            applyError={applyError}
            onApply={() => void onApply()}
          />
        </SettingsGroup>
      )}
    </>
  );
}
