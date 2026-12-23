"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  allOffChange,
  applyPreferencesChange,
  type EmailChange,
  type EmailPreferences,
  type PreferencesChange,
} from "../../shared/src/notifications/email.ts";

/**
 * The browser half of a product's email choices (`@codefox/shared/notifications/email`): GET the person's {@link
 * EmailPreferences} from `url`, PATCH `{ choices?, inbox?, digest? }` back. What it returns is the bell's `email`
 * prop (`Notifications.tsx`). It reads nothing until `load` is first called (the panel calls it when the Email
 * view opens).
 */

export type EmailPreferencesState = {
  /** The person's choices; undefined until loaded. */
  preferences: EmailPreferences | undefined;
  /** The last load or save failed. */
  failed: boolean;
  /** A change is on its way to the server. */
  saving: boolean;
  /** Reads the choices (again). */
  load: () => void;
  /** Sends a change, drawn at once; a refused change puts the last answer back. */
  change: (change: EmailChange) => void;
  /** Turns every topic off at once (the view's "Pause all email"). */
  pauseAll: () => void;
  /** Turns a topic's in-app feed on or off, where the product offers that. */
  setInbox: (topic: string, on: boolean) => void;
  /** Changes how often the digest is sent, where the product sends one. */
  setDigest: (value: string) => void;
  /** Changes one of the product's other choices (`NoticeExtra`). */
  setExtra: (id: string, value: string) => void;
  /** Sends a whole change at once, drawn as one. */
  apply: (change: Partial<PreferencesChange>) => void;
};

/**
 * `headers` ride on the GET and the PATCH. Keep the object stable or pass a literal whose values do not change:
 * the requests read it when they are made. `fallback` is read when `url` does not answer (Admin has signed this
 * browser out), and a change goes where the choices came from.
 */
export function useEmailPreferences(url: string, headers?: Record<string, string>, fallback?: string): EmailPreferencesState {
  const [preferences, setPreferences] = useState<EmailPreferences | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(0);
  // The last answer the server gave: what a refused change falls back to.
  const confirmed = useRef<EmailPreferences | undefined>(undefined);
  const live = useRef(true);
  const extra = useRef(headers);
  extra.current = headers;
  // Where the choices on screen came from: `url`, or `fallback`.
  const from = useRef(url);
  // Set on mount as well as cleared on unmount: React's StrictMode runs effects twice in development, and a flag
  // only ever cleared would leave the settings modal on Loading for good.
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);

  const accept = useCallback((next: EmailPreferences) => {
    confirmed.current = next;
    if (live.current) {
      setPreferences(next);
      setFailed(false);
    }
  }, []);

  const load = useCallback(() => {
    const read = async (at: string) => {
      const res = await fetch(at, { cache: "no-store", headers: extra.current, credentials: "include" });
      if (!res.ok) throw new Error(`email preferences: HTTP ${res.status}`);
      const next = (await res.json()) as EmailPreferences;
      from.current = at;
      accept(next);
    };
    void read(url)
      .catch((error) => {
        if (!fallback) throw error;
        return read(fallback);
      })
      .catch(() => live.current && setFailed(true));
  }, [url, fallback, accept]);

  const send = useCallback(
    (delta: Partial<PreferencesChange>) => {
      setPreferences((p) => (p ? applyPreferencesChange(p, delta) : p));
      setSaving((n) => n + 1);
      const body = { ...(delta.email ? { choices: delta.email } : {}), ...(delta.inbox ? { inbox: delta.inbox } : {}), ...(delta.digest !== undefined ? { digest: delta.digest } : {}), ...(delta.extras ? { extras: delta.extras } : {}) };
      void fetch(from.current, {
        method: "PATCH",
        credentials: "include",
        headers: { ...extra.current, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`email preferences: HTTP ${res.status}`);
          accept((await res.json()) as EmailPreferences);
        })
        .catch(() => {
          if (!live.current) return;
          setPreferences(confirmed.current);
          setFailed(true);
        })
        .finally(() => live.current && setSaving((n) => n - 1));
    },
    [accept],
  );

  const change = useCallback((delta: EmailChange) => send({ email: delta }), [send]);
  const setInbox = useCallback((topic: string, on: boolean) => send({ inbox: { [topic]: on } }), [send]);
  const setDigest = useCallback((value: string) => send({ digest: value }), [send]);
  const setExtra = useCallback((id: string, value: string) => send({ extras: { [id]: value } }), [send]);

  const pauseAll = useCallback(() => {
    const off = preferences && allOffChange(preferences.topics);
    if (off) change(off);
  }, [preferences, change]);

  return { preferences, failed, saving: saving > 0, load, change, pauseAll, setInbox, setDigest, setExtra, apply: send };
}
