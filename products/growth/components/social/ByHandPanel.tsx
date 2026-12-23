"use client";

import { useRouter } from "next/navigation";
import { ActionForm } from "@/components/shell/answers";
import { HEAD } from "@/lib/brand/head";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { toast } from "@/packages/brand/react/Toaster";
import { BY_HAND } from "@/lib/social/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

function CopyPart({ label, value }: { label: string; value: string }) {
  return (
    <div className="growth-stack-tight">
      <span className="growth-muted">{label}</span>
      <CopyField prose label={label} value={value} />
    </div>
  );
}

/** Only its person marks it. */
export function ByHandPanel({ postId, accountId, parts, pictures, profileUrl, network, figures, mayMark, mark }: {
  postId: string;
  accountId: string;
  /** `copyParts`: the same the reminder mail gives. */
  parts: ReadonlyArray<{ label: string; value: string }>;
  /** A PDF has no alt text (`alt` null): its title is one of the parts. */
  pictures: Array<{ href: string; name: string; alt: string | null }>;
  profileUrl: string | null;
  network: string;
  /** Whether the account's posting service can read a marked post's figures from its link. */
  figures: boolean;
  mayMark: boolean;
  mark: Run;
}) {
  const router = useRouter();
  return (
    <div className="growth-stack" id={`by-hand-${accountId}`}>
      {parts.map((p) => (
        <CopyPart key={p.label} label={p.label} value={p.value} />
      ))}
      {pictures.length ? (
        <ul className="growth-stack-tight" aria-label="Its pictures, video or PDF, to download">
          {pictures.map((p) => (
            <li key={p.href}>
              <a className={buttonClass({ variant: "secondary", size: "sm" })} href={p.href} download={p.name}>
                <Icon name="download" /> {p.name}
              </a>{" "}
              {p.alt === null ? null : <span className="growth-muted">Alt text: {p.alt || "none"}</span>}
            </li>
          ))}
        </ul>
      ) : null}
      {profileUrl ? (
        <span>
          <Link href={profileUrl} external>
            Open the account on {network}
          </Link>
        </span>
      ) : null}
      {mayMark ? (
        <ActionForm
          action={mark}
          onSuccess={(state) => {
            if (state.notice) toast(state.notice, { tone: "success" });
            router.refresh();
          }}
          footer={
            <FormActions>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Marking…">
                Mark as posted
              </SubmitButton>
            </FormActions>
          }
        >
          <input type="hidden" name="post" value={postId} />
          <input type="hidden" name="account" value={accountId} />
          <Field label="Link to the live post" hint={figures ? "Optional. With it, its figures are read where the posting service can read them." : `Optional. ${BY_HAND.noFigures}`}>
            <Input name="link" type="url" inputMode="url" placeholder="https://" spellCheck={false} />
          </Field>
        </ActionForm>
      ) : (
        <p className="growth-muted">Its person posts it and marks it posted: the account&apos;s owner, or for the company&apos;s, a person who can manage {HEAD.place}.</p>
      )}
    </div>
  );
}
