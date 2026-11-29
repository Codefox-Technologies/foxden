"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { validateDefinition, type FormDefinition, type Issue } from "@codefoxai/pampas-core";
import { toastError } from "@/packages/brand/react/Toaster";
import { isTypingTarget } from "@/packages/brand/react/keys";
import { useBuilderStore } from "./store";
import type { Command, CssReportEntry } from "./types";

type AutosavePhase = "idle" | "retrying" | "error";
type LabelHistory = { past: string[]; future: string[] };

const AUTOSAVE_DELAY_MS = 600;
/** Browsers cap a keepalive request's body at 64 KiB; past this the unload prompt stays. */
const KEEPALIVE_MAX_BYTES = 60_000;
const RETRY_DELAY_MS = 2_000;
const MAX_RETRIES = 3;
const VALIDATION_DELAY_MS = 300;

function cssReportEntries(value: unknown): CssReportEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): CssReportEntry[] => {
    if (
      entry && typeof entry === "object"
      && "at" in entry && typeof entry.at === "string"
      && "reason" in entry && typeof entry.reason === "string"
    ) {
      return [{ at: entry.at, reason: entry.reason }];
    }
    return [];
  });
}

/**
 * Shared definition-editing machinery for the build and logic routes:
 * the builder store plus autosave (debounce, 409/422 handling, retry),
 * debounced validation, the beforeunload-while-dirty prompt, mod+z/mod+shift+z,
 * and the undo/redo label history behind the header tooltips.
 */
export function useDefinitionEditor(
  formId: string,
  initial: { definition: FormDefinition; revision: number; keysLocked: boolean },
) {
  const store = useBuilderStore(initial);
  const [autosavePhase, setAutosavePhase] = useState<AutosavePhase>("idle");
  const [autosaveCycle, setAutosaveCycle] = useState(0);
  const [conflictRevision, setConflictRevision] = useState<number | null>(null);
  const [labelHistory, setLabelHistory] = useState<LabelHistory>({ past: [], future: [] });
  const revisionRef = useRef(initial.revision);
  const latestDefinitionRef = useRef(store.def);
  const inFlightRef = useRef(false);
  const unmountedRef = useRef(false);
  const markSavedRef = useRef(store.markSaved);
  const markConflictRef = useRef(store.markConflict);
  const markErrorRef = useRef(store.markError);
  const setIssuesRef = useRef(store.setIssues);
  const setCssReportRef = useRef(store.setCssReport);
  /** Sends the waiting save now instead of after the debounce; true when it can outlive the page. */
  const saveNowRef = useRef<((keepalive: boolean) => boolean) | null>(null);
  const dev = process.env.NODE_ENV === "development";

  latestDefinitionRef.current = store.def;
  markSavedRef.current = store.markSaved;
  markConflictRef.current = store.markConflict;
  markErrorRef.current = store.markError;
  setIssuesRef.current = store.setIssues;
  setCssReportRef.current = store.setCssReport;

  const dispatch = useCallback((command: Command | null) => {
    if (!command) return;
    const changesDefinition = command.apply(store.def) !== store.def;
    store.dispatch(command);
    if (changesDefinition) {
      setLabelHistory((history) => ({
        past: [...history.past, command.label].slice(-100),
        future: [],
      }));
    }
  }, [store]);

  const undo = useCallback(() => {
    if (!store.canUndo) return;
    store.undo();
    setLabelHistory((history) => {
      const label = history.past.at(-1);
      return label
        ? { past: history.past.slice(0, -1), future: [...history.future, label] }
        : history;
    });
  }, [store]);

  const redo = useCallback(() => {
    if (!store.canRedo) return;
    store.redo();
    setLabelHistory((history) => {
      const label = history.future.at(-1);
      return label
        ? { past: [...history.past, label].slice(-100), future: history.future.slice(0, -1) }
        : history;
    });
  }, [store]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      // An in-app link unmounts the editor without a pagehide: send the waiting save on its
      // way out first (this cleanup runs before the autosave effect's drops it).
      void saveNowRef.current?.(true);
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!store.dirty || conflictRevision !== null || inFlightRef.current) return;
    let definition = store.def;
    let started = false;

    const saveNow = (keepalive: boolean): boolean => {
      if (started) return false;
      started = true;
      window.clearTimeout(timeout);
      if (saveNowRef.current === saveNow) saveNowRef.current = null;
      inFlightRef.current = true;
      setAutosavePhase("idle");
      let body = JSON.stringify({ definition, revision: revisionRef.current });
      // keepalive lets the request finish after the tab is gone (reload, close, navigate away)
      const outlives = keepalive && body.length <= KEEPALIVE_MAX_BYTES;

      void (async () => {
        let retries = 0;
        let keepaliveBody = outlives;
        // a first attempt always goes, even after unmount; retries stop once the editor is gone
        while (retries === 0 || !unmountedRef.current) {
          try {
            const response = await fetch(`/api/admin/forms/${formId}/definition`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: retries === 0 ? body : JSON.stringify({ definition, revision: revisionRef.current }),
              keepalive: keepaliveBody && retries === 0,
            });

            if (response.status === 409) {
              const result = await response.json() as { revision?: number };
              inFlightRef.current = false;
              if (!unmountedRef.current) {
                setAutosavePhase("idle");
                setConflictRevision(result.revision ?? revisionRef.current);
                markConflictRef.current(result.revision ?? revisionRef.current);
              }
              return;
            }
            if (response.status === 422) {
              const result = await response.json().catch(() => null) as
                | { issues?: Issue[] }
                | null;
              inFlightRef.current = false;
              if (!unmountedRef.current) {
                setAutosavePhase("idle");
                // an edit made while this save was in flight may fix what it refused: send
                // that instead of showing issues about a definition nobody is looking at
                if (latestDefinitionRef.current !== definition) {
                  setAutosaveCycle((cycle) => cycle + 1);
                  return;
                }
                setIssuesRef.current(Array.isArray(result?.issues) ? result.issues : []);
                // the save line and the inline issues say it; a toast on top was a third voice
                markErrorRef.current();
              }
              return;
            }
            // The Response itself: toastError words its status ("The server had a problem…").
            if (!response.ok) throw response;

            const result = await response.json() as { revision?: number; cssReport?: unknown };
            if (typeof result.revision !== "number") throw new Error("The server did not confirm the save.");
            revisionRef.current = result.revision;
            if (unmountedRef.current) {
              // an edit made while this save was in flight has no editor left to queue it
              // (an in-app link to another tab): send it now, on the revision just returned
              if (latestDefinitionRef.current !== definition) {
                definition = latestDefinitionRef.current;
                body = JSON.stringify({ definition, revision: revisionRef.current });
                keepaliveBody = body.length <= KEEPALIVE_MAX_BYTES;
                retries = 0;
                continue;
              }
              inFlightRef.current = false;
              return;
            }
            inFlightRef.current = false;

            setAutosavePhase("idle");
            setCssReportRef.current(cssReportEntries(result.cssReport));
            if (latestDefinitionRef.current === definition) {
              markSavedRef.current(result.revision, definition);
            } else {
              setAutosaveCycle((cycle) => cycle + 1);
            }
            return;
          } catch (error) {
            retries += 1;
            if (retries > MAX_RETRIES) {
              inFlightRef.current = false;
              if (!unmountedRef.current) {
                setAutosavePhase("error");
                toastError("Could not save your changes. Make another edit to try again.", error);
              }
              return;
            }

            if (!unmountedRef.current) setAutosavePhase("retrying");
            await new Promise<void>((resolve) => window.setTimeout(resolve, RETRY_DELAY_MS));
          }
        }
        inFlightRef.current = false;
      })();
      return outlives;
    };

    const timeout = window.setTimeout(() => saveNow(false), AUTOSAVE_DELAY_MS);
    saveNowRef.current = saveNow;

    return () => {
      window.clearTimeout(timeout);
      if (saveNowRef.current === saveNow) saveNowRef.current = null;
    };
  }, [autosaveCycle, conflictRevision, formId, store.def, store.dirty]);

  // Leaving or hiding the tab sends the waiting save at once, so a reload a moment
  // after typing keeps the edit.
  useEffect(() => {
    const flush = () => void saveNowRef.current?.(true);
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flushWhenHidden);
    };
  }, []);

  // The leave prompt only when the edit could still be lost: a save already in
  // flight, one the server refused, or one too large to send on the way out.
  useEffect(() => {
    if (!store.dirty) return;
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      if (saveNowRef.current?.(true)) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [store.dirty]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      if (isTypingTarget(event.target)) return;

      if (event.shiftKey) {
        if (!store.canRedo) return;
        event.preventDefault();
        redo();
      } else {
        if (!store.canUndo) return;
        event.preventDefault();
        undo();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [redo, store.canRedo, store.canUndo, undo]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const result = validateDefinition(store.def, { dev });
      store.setIssues(result.ok ? [] : result.issues);
    }, VALIDATION_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [store.def]);

  const reload = useCallback(() => {
    window.location.reload();
  }, []);

  const saveText = conflictRevision !== null
    ? "Not saved: changed elsewhere"
    : autosavePhase === "retrying" || autosavePhase === "error"
    ? "Couldn't save, retrying"
    : store.saveState === "error"
      ? "Can't save, fix the issues"
      : store.saveState === "saved"
        ? "Saved"
        : "Saving…";

  return {
    ...store,
    dispatch,
    undo,
    redo,
    conflictRevision,
    reload,
    saveText,
    undoLabel: labelHistory.past.at(-1),
    redoLabel: labelHistory.future.at(-1),
  };
}
