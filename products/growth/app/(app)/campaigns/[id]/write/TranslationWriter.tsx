"use client";

import { useRef, useState } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { EmailEditor, type EmailEditorProps } from "@/components/email-editor/EmailEditor";
import { EditorFoot } from "@/components/shell/EditorChrome";

/**
 * Mark ready carries the version the editor was drawn with, or the one the person's own save left, so what is
 * marked is what the person read; words a tool wrote since are refused until they are read.
 */
export function TranslationWriter({
  id,
  language,
  ready: readyAtFirst,
  version: versionAtFirst,
  writtenBy,
  markReady,
  save,
  of = "this email",
  whenReady = "once a person marks it ready here",
  back = { href: `/campaigns/${id}`, label: "Back to the email" },
  older = null,
  ...props
}: Omit<EmailEditorProps, "chrome" | "save"> & {
  id: string;
  /** Said when it is ready and its email changed after it was read: a finding, never a stop. */
  older?: string | null;
  of?: string;
  whenReady?: string;
  back?: { href: string; label: string };
  language: string;
  ready: boolean;
  version: string;
  writtenBy: { name: string; tool: boolean } | null;
  markReady: (ready: boolean, version: string | null) => Promise<ActionState<{ version?: string }>>;
  save: (input: Parameters<EmailEditorProps["save"]>[0]) => Promise<ActionState<{ version?: string }>>;
}) {
  const version = useRef(versionAtFirst);
  const [ready, setReady] = useState(readyAtFirst);
  const [byTool, setByTool] = useState(writtenBy?.tool ?? false);
  const [busy, setBusy] = useState(false);
  // The version the person's own save leaves is what they read, and a ready translation they edit stays theirs.
  const saved = async (input: Parameters<EmailEditorProps["save"]>[0]) => {
    const done = await answerOf(save(input));
    if (!done.error && done.version) {
      version.current = done.version;
      setByTool(false);
    }
    return done;
  };
  const writer = writtenBy ? (byTool ? `Last written by a tool (${writtenBy.name}): read every word before you mark it ready.` : `Last written by ${writtenBy.name}.`) : null;
  return (
    <EmailEditor
      key={language}
      {...props}
      save={saved}
      chrome={({ dirty, save: saveNow }) => ({
        state: <Chip size="sm" tone={ready ? "success" : "warning"}>{ready ? `${language}: ready` : `${language}: draft`}</Chip>,
        actions: (
          <Button
            size="sm"
            variant={ready ? "secondary" : "primary"}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                if (!ready && dirty && !(await saveNow())) return;
                const done = await answerOf(markReady(!ready, ready ? null : version.current));
                if (done.error) return void toastError("That did not change", done.error);
                if (done.version) version.current = done.version;
                setReady(!ready);
                toast(done.notice ?? "Saved.", { tone: "success" });
              } finally {
                setBusy(false);
              }
            }}
          >
            {ready ? "Not ready" : "Mark ready"}
          </Button>
        ),
        notice: (
          <Alert tone={(byTool && !ready) || (older && ready) ? "warning" : "info"}>
            {`The ${language} translation of ${of}. Change only its words: its readers get it in place of the email ${whenReady}.${writer ? ` ${writer}` : ""}${older && ready ? ` ${older}` : ""}`}
          </Alert>
        ),
        foot: (
          <EditorFoot summary={<span>{`${language} translation`}</span>}>
            <NextLink
              className={buttonClass({ variant: "secondary" })}
              href={back.href}
              onClick={async (event) => {
                if (!dirty) return;
                event.preventDefault();
                if (await saveNow()) window.location.assign(back.href);
              }}
            >
              {back.label}
            </NextLink>
          </EditorFoot>
        ),
      })}
    />
  );
}
