"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Alert } from "@/packages/brand/react/Notice";
import { EmailEditor, type EmailEditorProps } from "@/components/email-editor/EmailEditor";
import { StateMark } from "@/components/moments/StateMark";
import { EditorFoot } from "@/components/shell/EditorChrome";
import { SentBackNotice, type SentBack } from "../../SentBack";

/** Going on to the campaign's own page saves the email first, so nothing written is left behind. */
export function CampaignWriter({
  id,
  sentBack = null,
  version = "a",
  versions,
  copyOfA = false,
  leftOut = null,
  ...props
}: Omit<EmailEditorProps, "chrome"> & {
  id: string;
  sentBack?: SentBack | null;
  version?: "a" | "b" | "c";
  versions?: ReadonlyArray<"a" | "b" | "c">;
  copyOfA?: boolean;
  leftOut?: string | null;
}) {
  const router = useRouter();
  return (
    <EmailEditor
      key={version}
      {...props}
      chrome={({ dirty, save }) => ({
        state: <StateMark state="draft" />,
        figures: versions ? (
          <Segmented
            label="Version"
            size="sm"
            value={version}
            onValueChange={async (v) => {
              if (dirty && !(await save())) return;
              router.push(`/campaigns/${id}/write${v === "a" ? "" : `?version=${v}`}`);
            }}
            options={versions.map((v) => ({ value: v, label: `Version ${v.toUpperCase()}` }))}
          />
        ) : undefined,
        notice:
          sentBack || copyOfA || leftOut ? (
            <>
              {sentBack ? <SentBackNotice sentBack={sentBack} /> : null}
              {leftOut ? <Alert tone="info">{leftOut}</Alert> : null}
              {copyOfA ? <Alert tone="info">Version {version.toUpperCase()} is a copy of A until you change it. The test compares the emails, so change what you want to test.</Alert> : null}
            </>
          ) : undefined,
        foot: (
          <EditorFoot summary={null}>
            <Button
              variant="primary"
              onClick={async () => {
                if (dirty && !(await save())) return;
                router.push(`/campaigns/${id}`);
              }}
            >
              Next: who gets it
            </Button>
          </EditorFoot>
        ),
      })}
    />
  );
}
