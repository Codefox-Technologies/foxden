"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useEffect, useRef, useState, useTransition } from "react";
import { ReauthDialog, type ReauthMethod } from "@/components/ReauthDialog";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { SettingsGroup } from "@/packages/brand/react/Frame";
import { Textarea } from "@/packages/brand/react/inputs";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { normalizeOrigin } from "./OriginsEditor";

type HeadHtmlMode = "immediate" | "after_welcome";
type HeadHtmlInput = { html: string; hosts: string[]; mode: HeadHtmlMode };
type HeadHtmlResult =
  | { ok: true }
  | { error: "reauth_required" | "forbidden" | "head_html_too_large" | "head_html_hosts_invalid" };

/** Where an unsaved draft waits while the person confirms through Codefox, which leaves this page and comes back. */
const DRAFT_KEY = "pampas:head-html-draft";

function errorCopy(error: Exclude<HeadHtmlResult, { ok: true }>["error"]): string {
  if (error === "forbidden") return "Only people who manage Pampas can change head HTML.";
  if (error === "head_html_too_large") return "Head HTML must be 32 KB or less.";
  return "Use no more than 20 exact HTTPS origins without paths.";
}

export function HeadHtmlCard({
  initialHtml,
  initialHosts,
  initialMode,
  hasWelcome,
  saveHeadHtml,
  reauth,
  reauthMethod = "password",
}: {
  initialHtml: string;
  initialHosts: string[];
  initialMode: HeadHtmlMode;
  hasWelcome: boolean;
  saveHeadHtml: (input: HeadHtmlInput) => Promise<HeadHtmlResult>;
  reauth: (password: string) => Promise<ActionState>;
  reauthMethod?: ReauthMethod;
}) {
  const [html, setHtml] = useState(initialHtml);
  const [hosts, setHosts] = useState(initialHosts);
  const [mode, setMode] = useState<HeadHtmlMode>(initialMode);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const retryRef = useRef<() => void>(() => {});
  const entries = hosts.map((host) => host.trim()).filter(Boolean);
  const invalid = entries.some((host) => !normalizeOrigin(host, false));

  // Back from confirming through Codefox: the draft the person had typed, for this page only, then forgotten.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      sessionStorage.removeItem(DRAFT_KEY);
      const draft = raw ? (JSON.parse(raw) as HeadHtmlInput & { path?: string }) : null;
      if (!draft || draft.path !== window.location.pathname) return;
      setHtml(draft.html);
      setHosts(draft.hosts);
      setMode(draft.mode);
    } catch {
      // No storage (a private window): the person types it again.
    }
  }, []);

  function keepDraft() {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ html, hosts, mode, path: window.location.pathname }));
    } catch {
      // As above.
    }
  }

  function edited() {
    setSaved(false);
    setError(undefined);
  }

  function run(input: HeadHtmlInput) {
    setError(undefined);
    setSaved(false);
    startTransition(async () => {
      try {
        const result = await saveHeadHtml(input);
        if ("error" in result && result.error === "reauth_required") {
          retryRef.current = () => run(input);
          setReauthOpen(true);
          return;
        }
        if ("error" in result) {
          setError(errorCopy(result.error));
          toastError("Head HTML not saved", errorCopy(result.error));
          return;
        }
        setSaved(true);
        toast("Head HTML saved", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError(errorMessage(err));
        toastError("Head HTML not saved", err);
      }
    });
  }

  return (
    <SettingsGroup
      title="Head HTML"
      description="Scripts run on respondent pages, are visible to respondents, and are listed in the generated disclosure. Changes reach hosted pages within a minute."
    >
      <div className="grid gap-5 px-4 py-3">
        <Field label="Head HTML">
          <Textarea
            rows={12}
            textareaClassName="font-mono"
            spellCheck={false}
            value={html}
            onValueChange={(next) => {
              setHtml(next);
              edited();
            }}
          />
        </Field>
        <RadioGroup
          legend="Load mode"
          value={mode}
          onValueChange={(next) => {
            setMode(next as HeadHtmlMode);
            setSaved(false);
          }}
          options={[
            { value: "immediate", label: "Load immediately" },
            {
              value: "after_welcome",
              label: "Load after the welcome screen",
              description: hasWelcome
                ? undefined
                : "Loads only after the welcome screen. This form has no welcome screen yet, so it loads immediately.",
            },
          ]}
        />
        <div className="grid gap-1">
          <ListEditor
            label="Third-party hosts"
            addLabel="Add host"
            placeholder="https://example.com"
            max={20}
            value={hosts}
            onValueChange={(next) => {
              setHosts(next);
              edited();
            }}
            validate={(value) => value.trim() === "" || normalizeOrigin(value, false)
              ? null
              : "Enter an exact HTTPS origin like https://example.com, without a path."}
          />
          <p className="fx-settings-hint">List each exact HTTPS origin the HTML needs for scripts, images, or network requests.</p>
        </div>
        {error ? <Alert tone="danger" size="sm" live="assertive">{error}</Alert> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="primary"
            disabled={invalid}
            loading={pending}
            loadingLabel="Saving…"
            onClick={() => run({ html, hosts: entries.map((host) => normalizeOrigin(host, false)!), mode })}
          >
            Save head HTML
          </Button>
          {saved ? <span role="status" className="fx-settings-hint">Saved</span> : null}
        </div>
      </div>

      <ReauthDialog
        open={reauthOpen}
        onOpenChange={setReauthOpen}
        reauth={reauth}
        onConfirmed={() => retryRef.current()}
        method={reauthMethod}
        onLeave={keepDraft}
        warning={reauthMethod === "codefox"
          ? "This change affects this form's respondent pages, so confirm it's you to continue."
          : "This change affects this form's respondent pages, so enter your password again to continue."}
      />
    </SettingsGroup>
  );
}
