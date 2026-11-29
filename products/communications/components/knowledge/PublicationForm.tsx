"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, errorMessage, write } from "@/lib/client/api";
import { Button, Card } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { KnowledgeSource, KnowledgeVersion } from "@/lib/client/types";
function localNow() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
export function PublicationForm({
  source,
  version,
  published,
  userId,
  updated,
  reload,
}: {
  source: KnowledgeSource;
  version: KnowledgeVersion;
  published: KnowledgeVersion | null;
  userId: string;
  updated: () => void;
  reload: () => Promise<void>;
}) {
  const key = `communications:staff:${userId}:knowledge:${source.id}:${version.id}:publication`;
  const [dates, setDates] = useState({ from: localNow(), until: "" });
  const [ready, setReady] = useState(false);
  const [supersede, setSupersede] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) setDates(JSON.parse(stored));
    } catch {
      /* Keep local fields. */
    }
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, [key]);
  useEffect(() => {
    if (ready) {
      try {
        sessionStorage.setItem(key, JSON.stringify(dates));
      } catch {
        /* Keep local fields. */
      }
    }
  }, [key, dates, ready]);
  useEffect(() => {
    setSupersede(false);
  }, [published?.id]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const from = new Date(dates.from);
    const until = dates.until ? new Date(dates.until) : null;
    if (
      !Number.isFinite(from.getTime()) ||
      (until && (!Number.isFinite(until.getTime()) || until <= from))
    ) {
      setError(
        "Choose an effective start and an optional end later than the start.",
      );
      return;
    }
    if (busy || (published && !supersede)) return;
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      await write(
        `/knowledge/versions/${version.id}/publish`,
        {
          expectedRevision: source.revision,
          effectiveFrom: from.toISOString(),
          effectiveUntil: until?.toISOString() ?? null,
          supersedesVersionId: published?.id ?? null,
        },
        "POST",
        { "X-Communications-User": userId },
      );
      toast(`Version ${version.number} published.`, { tone: "success" });
      if (mounted.current) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* Storage may be unavailable. */
        }
        updated();
      }
    } catch (error) {
      toastError(`Could not publish version ${version.number}`, error);
      if (mounted.current) {
        setError(errorMessage(error));
        setConflict(
          error instanceof ApiError && error.code === "knowledge_changed",
        );
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  /* The library's fields: name label, meta hint above the control, meta error
     below. This read unfinished as two bare `<label>`s over `fx-input`s with
     the hint that belongs to one of them floating under both.

     The two dates stay one `datetime-local` input each rather than the
     library's DateInput + TimeInput pair: a publication window is one instant,
     and splitting it into four controls is a worse form than the native one. */
  return (
    <Card
      className="knowledge-publication"
      title="Publish this version"
      subtitle={
        version.audience === "external"
          ? "Approve this text as evidence for visitor replies during the effective period."
          : "Make this version available to staff during the effective period. It stays out of visitor replies."
      }
    >
      <form className="knowledge-form" onSubmit={submit}>
        <div className="knowledge-dates">
          <Field
            label="Effective from"
            required
            hint={`Your local time (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`}
          >
            <Input
              type="datetime-local"
              disabled={busy}
              required
              value={dates.from}
              onValueChange={(from) => setDates({ ...dates, from })}
            />
          </Field>
          <Field label="Effective until" optional hint="Empty for no expiry.">
            <Input
              type="datetime-local"
              disabled={busy}
              value={dates.until}
              onValueChange={(until) => setDates({ ...dates, until })}
            />
          </Field>
        </div>
        {published && (
          <div className="knowledge-supersede">
            <Checkbox
              disabled={busy}
              checked={supersede}
              onCheckedChange={setSupersede}
              label={`Supersede version ${published.number} immediately`}
              description="The old version stops being available as soon as you publish. Its text remains in version history."
            />
            {new Date(dates.from).getTime() > Date.now() && (
              <Alert tone="warning" size="sm">
                A future start will leave a gap with no active version until the effective date.
              </Alert>
            )}
          </div>
        )}
        {error && (
          <Alert
            tone="danger"
            size="sm"
            live="assertive"
            action={
              conflict ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={async () => {
                    try {
                      await reload();
                      setSupersede(false);
                      setError("");
                      setConflict(false);
                    } catch (failure) {
                      setError(errorMessage(failure));
                      toastError("Could not reload", failure);
                    }
                  }}
                >
                  Reload source
                </Button>
              ) : undefined
            }
          >
            {error}
          </Alert>
        )}
        <FormActions>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            loadingLabel="Publishing…"
            disabled={!ready || (!!published && !supersede)}
          >
            {published ? "Publish and supersede" : "Publish version"}
          </Button>
        </FormActions>
      </form>
    </Card>
  );
}
