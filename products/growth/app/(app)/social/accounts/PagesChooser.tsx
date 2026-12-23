"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import type { NetworkId } from "@/lib/social/networks/types";

export function PagesChooser({
  pages,
  connect,
  legend = "Pages",
  submitLabel = "Connect the ticked pages",
  hidden = {},
}: {
  pages: Array<{ id: string; name: string; network: string; label: string }>;
  connect: (prev: ActionState, form: FormData) => Promise<ActionState>;
  legend?: string;
  submitLabel?: string;
  /** Fields the form carries as they are (whose accounts these become). */
  hidden?: Record<string, string>;
}) {
  const router = useRouter();
  return (
    <ActionForm
      action={connect}
      onSuccess={(state) => {
        toast(state.notice ?? "Connected.", { tone: "success" });
        router.push("/social/accounts");
      }}
      footer={<SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Connecting…">{submitLabel}</SubmitButton>}
    >
      {Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <CheckboxGroup legend={legend} name="page" options={pages.map((p) => ({ value: p.id, label: <span className="growth-net-title"><NetworkMark channel={p.network as NetworkId} size="md" />{p.name}</span>, description: p.label }))} />
    </ActionForm>
  );
}
