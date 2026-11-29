"use client";

import { MonitorPlay, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Meeting } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button } from "@brand/react/controls";
import { Dialog, DialogContent, DialogTitle } from "@brand/react/Dialog";
import { Icon } from "@brand/react/icons";
import { brandMomentApi } from "./api";
import type { BrandMomentView } from "../types";
import { useBrand } from "@/components/Providers";
import { clockTime } from "@codefox/shared/format";

/**
 * Create brand moment — the operator's console for a short, silent, branded
 * clip, and for deciding to show it in a live call.
 *
 * The shape of this component is the product contract, so it is worth naming
 * what it deliberately does NOT do:
 *
 *   - Opening it performs no lookup, no crawl, no generation, no upload, and
 *     no playback. It reads state. That is all.
 *   - Nothing ever auto-plays. "Create" is internal; "Present in call" is the
 *     only thing a meeting can see, it is a separate control, and it asks
 *     again before it happens — because the people on the other side did not
 *     press it and cannot take it back.
 *   - There is no preview until the server has PROBED the media and accepted
 *     it. An operator is never shown a player for something that might not
 *     decode in front of a client.
 *
 * Accessibility, deliberately: progress is announced on a polite live region
 * that carries a STATUS, not a stream of events, so a screen-reader user gets
 * "rendering" and then "ready" rather than a sentence per poll. Nothing here
 * moves focus on its own; the confirm dialog takes focus because the operator
 * opened it, and gives it back.
 */

interface Props {
  meeting: Meeting;
}

const ERROR_COPY: Record<string, string> = {
  empty: "That file was empty.",
  too_large: "That image is too large. 8 MB is the limit.",
  unsupported_type: "That file isn't a PNG, JPEG or WebP the encoder could read.",
  svg_unsupported: "SVG isn't supported yet. Export the mark as a PNG and try again.",
  bad_accent: "That colour isn't a six-digit hex like #2B5CE6.",
  encode_failed: "The clip couldn't be rendered.",
  probe_failed: "The rendered clip couldn't be verified, so it wasn't kept.",
  output_rejected: "The rendered clip didn't pass validation, so it wasn't kept.",
  output_too_large: "The rendered clip came out too large to present.",
};

/** How often to look while something is rendering. Stops the moment it settles. */
const POLL_MS = 1500;

export function BrandMomentPanel({ meeting }: Props) {
  const brand = useBrand();
  const [state, setState] = useState<BrandMomentView | null>(null);
  const [label, setLabel] = useState("");
  const [domain, setDomain] = useState("");
  const [accent, setAccent] = useState("#2B5CE6");
  const [logo, setLogo] = useState<{ name: string; base64: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setState(await brandMomentApi.get(meeting.id, { signal }));
      } catch {
        // A read that fails leaves the last good state on screen rather than
        // blanking a panel an operator may be mid-decision in.
      }
    },
    [meeting.id],
  );

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  // "Is the bot in the call?" is the server's answer at read time, so re-ask
  // whenever the meeting's bot or status moves — a panel opened before the bot
  // joined must not keep Present locked until a reload.
  const firstStatusRead = useRef(true);
  useEffect(() => {
    if (firstStatusRead.current) {
      firstStatusRead.current = false;
      return;
    }
    void load();
  }, [meeting.status, meeting.botId, load]);

  // Poll only while there is something to wait for.
  useEffect(() => {
    if (state?.status !== "composing") return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [state?.status, load]);

  const onPick = useCallback((file: File) => {
    setError(null);
    const reader = new FileReader();
    reader.onerror = () => setError("That file couldn't be read.");
    reader.onload = () => {
      const raw = String(reader.result ?? "");
      setLogo({ name: file.name, base64: raw.slice(raw.indexOf(",") + 1) });
    };
    reader.readAsDataURL(file);
  }, []);

  const compose = useCallback(async () => {
    if (!logo || !label.trim()) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await brandMomentApi.send(meeting.id, {
        action: "compose",
        logo: logo.base64,
        label: label.trim(),
        ...(domain.trim() ? { domain: domain.trim() } : {}),
        accent,
      });
      setState(res.brandMoment);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the render.");
    } finally {
      setBusy(false);
    }
  }, [accent, domain, label, logo, meeting.id]);

  const present = useCallback(async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await brandMomentApi.send(meeting.id, { action: "present" });
      setState(res.brandMoment);
      setNote(res.note ?? "Playing on the bot's camera tile.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't present it.");
    } finally {
      setBusy(false);
    }
  }, [meeting.id]);

  const discard = useCallback(async () => {
    setBusy(true);
    try {
      const res = await brandMomentApi.send(meeting.id, { action: "discard" });
      setState(res.brandMoment);
      setNote(null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't discard it.");
    } finally {
      setBusy(false);
    }
  }, [meeting.id]);

  // From the server, which is the only side that knows the viewer's role.
  const canOperate = state?.canOperate ?? false;
  const rendering = state?.status === "composing";
  const ready = state?.status === "ready" && Boolean(state.assetId);
  const errorCode = state?.errorCode ? (ERROR_COPY[state.errorCode] ?? "That render failed.") : null;

  return (
    <section
      id="meeting-brand-moment"
      aria-labelledby="brand-moment-heading"
      className="rounded-2xl border border-border bg-surface p-4 shadow-sm"
    >
      <header className="flex items-center gap-2">
        <Icon name="sparkles" aria-hidden="true" className="h-4 w-4 text-accent" />
        <h3 id="brand-moment-heading" className="text-sm font-semibold text-foreground">
          Brand moment
        </h3>
      </header>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        A four-to-five second silent clip on the notetaker&rsquo;s camera tile: the {brand.name} card,
        the client&rsquo;s own mark, and back. Internal until you present it.
      </p>

      {/* One polite region carrying a STATE, not a running commentary. */}
      <p aria-live="polite" className="sr-only">
        {rendering ? "Rendering the brand moment." : ready ? "Brand moment ready to preview." : ""}
      </p>

      {!canOperate ? (
        <p className="mt-3 rounded-lg border border-border bg-surface-2 p-3 text-xs text-muted">
          Only the meeting owner or a manager can create or present a brand moment.
        </p>
      ) : (
        <>
          <div className="mt-3 grid gap-2">
            <label className="grid gap-1 text-xs font-medium text-muted">
              Client name
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={120}
                placeholder="Northwind"
                className="rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-muted">
              Domain <span className="font-normal">(optional, recorded as provenance)</span>
              <input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="northwind.com"
                className="rounded-lg border border-border bg-surface-2 px-2 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
            </label>
            <div className="grid gap-1 text-xs font-medium text-muted">
              Their mark <span className="font-normal">(PNG, JPEG or WebP, SVG not yet)</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                  Choose file
                </Button>
                <span className="truncate text-xs text-muted">{logo?.name ?? "No file chosen"}</span>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onPick(file);
                }}
              />
            </div>
            <label className="grid gap-1 text-xs font-medium text-muted">
              Their accent
              <input
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
                placeholder="#2B5CE6"
                className="w-32 rounded-lg border border-border bg-surface-2 px-2 py-1.5 font-mono text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
            </label>
          </div>

          {/* The disclosure. It is here, above the button, because an operator
              should not have to have read a doc to know what this spends and
              where the material goes. */}
          <p className="mt-3 rounded-lg border border-border bg-surface-2 p-2.5 text-xs leading-relaxed text-muted">
            Rendered on this server from the image you choose and the {brand.name} card. No transcript,
            notes, or attendee details are used, and nothing leaves this deployment.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={compose}
              disabled={busy || !logo || !label.trim()}
              loading={rendering}
              loadingLabel="Rendering…"
            >
              <Icon name="sparkles" aria-hidden="true" className="h-3.5 w-3.5" />
              Create brand moment
            </Button>
            {ready && (
              <Button type="button" variant="ghost" size="sm" onClick={discard} disabled={busy}>
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                Discard
              </Button>
            )}
          </div>
        </>
      )}

      {errorCode && (
        <p className="mt-3 rounded-lg border border-danger/40 bg-danger/5 p-2.5 text-xs text-foreground">
          {errorCode}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/5 p-2.5 text-xs text-foreground">
          {error}
        </p>
      )}

      {ready && state?.assetId && (
        <div className="mt-4 border-t border-border pt-3">
          <h4 className="text-xs font-semibold text-foreground">Preview</h4>
          {state.source && (
            <p className="mt-0.5 text-xs text-muted">
              {state.source.label}
              {state.source.domain ? ` · ${state.source.domain}` : ""} ·{" "}
              <span className="font-mono">{state.source.accent}</span>
              {state.templateVersion ? ` · ${state.templateVersion}` : ""}
            </p>
          )}
          {/* Muted AND without audio in the file. The player is muted because a
              preview must never make noise on the operator's own machine while
              they are in a call. */}
          <video
            key={state.assetId}
            src={brandMomentApi.previewUrl(meeting.id, state.assetId)}
            controls
            muted
            playsInline
            preload="metadata"
            className="mt-2 w-full rounded-lg border border-border bg-[#15130E]"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canOperate || busy || !state.held}
              onClick={() => setConfirming(true)}
              className={cn(state.held && "border-accent text-accent-ink")}
            >
              <MonitorPlay aria-hidden="true" className="h-3.5 w-3.5" />
              Present in call
            </Button>
            <span className="text-xs text-muted">
              {state.held
                ? "Plays once, on this meeting's camera tile only."
                : "The bot isn't in the call, so there's nothing to present on."}
            </span>
          </div>
          {state.presentCount > 0 && (
            <p className="mt-2 text-xs text-muted">
              Presented {state.presentCount} {state.presentCount === 1 ? "time" : "times"}
              {state.presentedAt ? ` · last ${clockTime(state.presentedAt, { zone: true })}` : ""}
            </p>
          )}
          {note && <p className="mt-2 text-xs text-accent-ink">{note}</p>}
        </div>
      )}

      {/* The second confirmation. The first said "make this"; this one says
          "show it to the people in the call", which is a different decision and
          the only one they cannot take back. */}
      {confirming && (
        <Dialog open onClose={() => setConfirming(false)}>
        <DialogContent size="sm">
          <DialogTitle>Present in call?</DialogTitle>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Everyone in <span className="font-medium text-foreground">{meeting.title}</span> will see
            this play on the {brand.name} notetaker&rsquo;s camera tile. It runs once, without sound,
            and the tile returns to normal afterwards.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={present} disabled={busy}>
              <MonitorPlay aria-hidden="true" className="h-3.5 w-3.5" />
              Present it
            </Button>
          </div>
        </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
