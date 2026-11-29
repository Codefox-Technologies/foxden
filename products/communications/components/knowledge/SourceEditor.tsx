"use client";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "@/lib/client/api";
import type {
  KnowledgeAudience,
  KnowledgeSource,
  KnowledgeVersion,
  StaffWorkspace,
} from "@/lib/client/types";
import { Button, Card, Select } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { FileDrop, FileList } from "@/packages/brand/react/FileDrop";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export function SourceEditor({
  workspace,
  source,
  initialVersion,
  saved,
  reload,
  cancel,
}: {
  workspace: StaffWorkspace;
  source?: KnowledgeSource;
  initialVersion?: KnowledgeVersion;
  saved: (source: KnowledgeSource) => void;
  reload: () => Promise<void>;
  cancel: () => void;
}) {
  const key = `communications:staff:${workspace.user.id}:knowledge:${source?.id ?? "new"}:upload`;
  const [draft, setDraft] = useState({
    title: initialVersion?.title ?? "",
    audience: initialVersion?.audience ?? ("external" as KnowledgeAudience),
    inboxId: source?.inboxId ?? workspace.inboxes[0]?.id ?? "",
  });
  const [ready, setReady] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) setDraft(JSON.parse(stored));
    } catch {
      /* Storage may be unavailable. */
    }
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, [key]);
  useEffect(() => {
    if (ready) {
      try {
        sessionStorage.setItem(key, JSON.stringify(draft));
      } catch {
        /* Keep the in-memory draft. */
      }
    }
  }, [draft, key, ready]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || busy) return;
    if (
      !file.size ||
      file.size > 5 * 1024 * 1024 ||
      !/\.(txt|md|pdf)$/i.test(file.name)
    ) {
      setError(
        "Choose a non-empty text, Markdown or PDF file of at most 5 MB.",
      );
      return;
    }
    setBusy(true);
    setError("");
    setConflict(false);
    const form = new FormData();
    form.set("title", draft.title);
    form.set("audience", draft.audience);
    form.set("inboxId", draft.inboxId);
    form.set("file", file);
    if (source) {
      form.set("sourceId", source.id);
      form.set("expectedRevision", String(source.revision));
    }
    try {
      const result = await api<KnowledgeSource>("/knowledge", {
        method: "POST",
        body: form,
        headers: { "X-Communications-User": workspace.user.id },
      });
      // Account cookies can change before workspace polling catches up.
      const current = await api<StaffWorkspace>("/workspace");
      if (!mounted.current || current.user.id !== workspace.user.id) return;
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Storage may be unavailable. */
      }
      toast(source ? `New version of ${result.title} uploaded.` : `${result.title} added.`, {
        tone: "success",
        description: "It is a draft until a manager publishes it.",
      });
      saved(result);
    } catch (error) {
      toastError(source ? "Could not upload the new version" : "Could not add the source", error);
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
  /* The four fields are the library's `Field` around the library's controls.
     They were bare `<label>`s wrapping the control because `controls.tsx`'s
     deprecated Field cloned its child to carry the id, and for a Select that id
     landed on the native element behind the trigger — which moved what the
     label pointed at. `Form.tsx`'s Field passes its id, label, hint and error
     through context instead, which `Select`, `Input` and `FileDrop` all read,
     so the labelling is right without a clone. */
  /* A new source already has the screen's own head saying what this is
     (KnowledgeWorkspace), so the card carries a title only where it is one
     card among several — the new version of a source that already exists. */
  return (
    <Card
      className="knowledge-editor"
      title={source ? "New version" : undefined}
      subtitle={
        source
          ? "Upload a replacement as a separate draft. The existing publication stays in place until you explicitly supersede it."
          : undefined
      }
    >
      <form className="knowledge-form" onSubmit={submit}>
        <Field label="Title" required>
          <Input
            required
            maxLength={200}
            disabled={busy}
            value={draft.title}
            onValueChange={(title) => setDraft({ ...draft, title })}
          />
        </Field>
        <Field
          label="Inbox"
          required
          error={workspace.inboxes.length ? undefined : "You have no inbox access to add a source to."}
        >
          {workspace.inboxes.length ? (
            <Select
              disabled={!!source || busy}
              required
              value={draft.inboxId}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => setDraft({ ...draft, inboxId: event.target.value })}
            >
              {workspace.inboxes.map((inbox) => (
                <option key={inbox.id} value={inbox.id}>
                  {inbox.name}
                </option>
              ))}
            </Select>
          ) : null}
        </Field>
        <Field
          label="Audience"
          hint={
            draft.audience === "external"
              ? "External: approved evidence for visitor replies during its effective period. This does not publish a document on the web."
              : "Internal: staff only. This source will never be evidence for a visitor reply."
          }
        >
          <Select
            disabled={busy}
            value={draft.audience}
            onChange={(event: ChangeEvent<HTMLSelectElement>) =>
              setDraft({ ...draft, audience: event.target.value as KnowledgeAudience })
            }
          >
            <option value="external">External</option>
            <option value="internal">Internal</option>
          </Select>
        </Field>
        <Field
          label="File"
          required
          hint="Text, Markdown or PDF · up to 5 MB. Scanned PDFs need a text layer. Form details are kept in this tab; choose the file again after leaving or reloading."
        >
          <FileDrop
            accept=".txt,.md,.pdf"
            maxSize={5 * 1024 * 1024}
            required
            disabled={busy}
            uploading={busy}
            onFiles={(files) => {
              setFile(files[0] ?? null);
              setError("");
            }}
          />
        </Field>
        {file && (
          <FileList
            files={[{ id: file.name, name: file.name, size: file.size, type: file.type, status: busy ? "uploading" : "queued" }]}
            disabled={busy}
            onRemove={() => setFile(null)}
          />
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
                      setConflict(false);
                      setError("");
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
            loadingLabel="Extracting text…"
            disabled={!ready || !workspace.inboxes.length}
          >
            Save draft
          </Button>
          <Button type="button" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </FormActions>
        {busy && (
          <p role="status" className="fx-hint">
            Reading the file and preparing its text preview…
          </p>
        )}
      </form>
    </Card>
  );
}
