"use client";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import type {
  KnowledgeAudience,
  KnowledgeSource,
  KnowledgeVersion,
  StaffWorkspace,
} from "@/lib/client/types";
import { Button, Card, Select } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Segmented } from "@/packages/brand/react/Filter";
import { FileDrop, FileList } from "@/packages/brand/react/FileDrop";
import { Alert } from "@/packages/brand/react/Notice";
import type { PageChoice } from "@codefox/shared/suite/library-pages.ts";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export function SourceEditor({
  workspace,
  source,
  initialVersion,
  saved,
  reload,
  cancel,
  page: begun,
}: {
  workspace: StaffWorkspace;
  /** A page in Documents to start with: one written up from an answer. */
  page?: { id: string; title: string; inboxId?: string };
  source?: KnowledgeSource;
  initialVersion?: KnowledgeVersion;
  saved: (source: KnowledgeSource) => void;
  reload: () => Promise<void>;
  cancel: () => void;
}) {
  const key = `communications:staff:${workspace.user.id}:knowledge:${source?.id ?? begun?.id ?? "new"}:upload`;
  const [draft, setDraft] = useState({
    title: initialVersion?.title ?? "",
    audience: initialVersion?.audience ?? (null as KnowledgeAudience | null),
    inboxId: source?.inboxId ?? workspace.inboxes.find((inbox) => inbox.id === begun?.inboxId)?.id ?? workspace.inboxes[0]?.id ?? "",
  });
  const headers = { "X-Communications-User": workspace.user.id };
  // Where Documents is connected a new source is a page in it, which can be read again when it changes; a file is the
  // other way. A source that is a file stays one.
  const [linked, setLinked] = useState(!!begun);
  const [from, setFrom] = useState<"page" | "file">(source ? "file" : "page");
  const [page, setPage] = useState(begun?.id ?? "");
  const fromPage = linked && from === "page";
  // Many pages are about one client, so a page starts as the team's own and answering customers from it is chosen. One
  // written up from a reply was a customer's answer already.
  const audience = draft.audience ?? (fromPage && !begun ? "internal" : "external");
  useEffect(() => {
    if (source) return;
    let live = true;
    // Refused with a pages_ code, it is connected and only this ask failed: the field says so when it is opened.
    api<{ linked: boolean }>("/knowledge/pages", { headers }).then((answer) => live && setLinked(answer.linked), (failure) => live && setLinked(failure instanceof ApiError && !!failure.code?.startsWith("pages_")));
    return () => { live = false; };
    // `headers` is rebuilt every render; this is asked once for each time the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);
  async function choosePage(query: string, signal: AbortSignal) {
    try {
      const { pages } = await api<{ pages: PageChoice[] }>(`/knowledge/pages?q=${encodeURIComponent(query)}`, { headers, signal });
      setError("");
      return pages.map((p) => ({ value: p.ref.replace(/^page\//, ""), label: p.title, detail: p.detail ?? undefined }));
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
      throw failure;
    }
  }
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
    if (busy || (fromPage ? !page : !file)) return;
    if (!fromPage && file && (
      !file.size ||
      file.size > 5 * 1024 * 1024 ||
      !/\.(txt|md|pdf)$/i.test(file.name)
    )) {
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
    form.set("audience", audience);
    form.set("inboxId", draft.inboxId);
    if (file) form.set("file", file);
    if (source) {
      form.set("sourceId", source.id);
      form.set("expectedRevision", String(source.revision));
    }
    try {
      const result = fromPage
        ? await write<KnowledgeSource>("/knowledge/pages", { inboxId: draft.inboxId, audience, pageId: page }, "POST", headers)
        : await api<KnowledgeSource>("/knowledge", { method: "POST", body: form, headers });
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
        {linked && !source && (
          <Segmented
            label="Where the text is"
            value={from}
            onValueChange={(value) => { setFrom(value as "page" | "file"); setError(""); }}
            options={[{ value: "page", label: "A page in Documents" }, { value: "file", label: "A file" }]}
          />
        )}
        {fromPage ? (
          <Field label="Page" required hint="You hear when the page changes, and read it again with one press. A page marked internal or confidential is not listed.">
            <Combobox
              required
              disabled={busy}
              value={page}
              onValueChange={setPage}
              options={begun ? [{ value: begun.id, label: begun.title }] : undefined}
              loadOptions={choosePage}
              placeholder="Find a page by its title"
              emptyText="No page of yours has that title."
            />
          </Field>
        ) : (
        <Field label="Title" required>
          <Input
            required
            maxLength={200}
            disabled={busy}
            value={draft.title}
            onValueChange={(title) => setDraft({ ...draft, title })}
          />
        </Field>
        )}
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
            audience === "external"
              ? "External: approved evidence for visitor replies during its effective period. This does not publish a document on the web."
              : "Internal: staff only. This source will never be evidence for a visitor reply."
          }
        >
          <Select
            disabled={busy}
            value={audience}
            onChange={(event: ChangeEvent<HTMLSelectElement>) =>
              setDraft({ ...draft, audience: event.target.value as KnowledgeAudience })
            }
          >
            <option value="external">External</option>
            <option value="internal">Internal</option>
          </Select>
        </Field>
        {!fromPage && (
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
        )}
        {!fromPage && file && (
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
            loadingLabel={fromPage ? "Reading the page…" : "Extracting text…"}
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
            Reading the {fromPage ? "page" : "file"} and preparing its text preview…
          </p>
        )}
      </form>
    </Card>
  );
}
