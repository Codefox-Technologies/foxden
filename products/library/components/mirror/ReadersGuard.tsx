"use client";

import type { FormEvent, ReactNode } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";

/**
 * §5.7's explicit choice, asked again on a mirrored space's settings. It wraps the forms that change
 * who reads the space (its rung, and adding someone), and before one that would let more people read
 * it is sent, asks the manager whether they mean those people to read the mirrored files. A yes sends
 * the form with `mirrorReadersChosen`, without which the server refuses the change
 * (`requireReadersChoice`, lib/mirror/config.ts). The server decides who is new; this only asks where
 * a change might let someone in, in the words the page worked out for it.
 */
export function MirrorReadersGuard({
  children,
  rungWords,
  addWords,
}: {
  children: ReactNode;
  /** For each rung that would let more people in, what to say. */
  rungWords: Partial<Record<string, string>>;
  /** What to say before adding someone; null where everyone reads it already. */
  addWords: string | null;
}) {
  const confirm = useConfirm();
  const onSubmitCapture = (event: FormEvent<HTMLDivElement>) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.querySelector('input[name="mirrorReadersChosen"]')) return;
    const rung = form.querySelector<HTMLInputElement>('input[name="visibility"]:checked')?.value;
    const message = rung !== undefined ? rungWords[rung] : form.querySelector('[name="email"]') ? addWords : null;
    if (!message) return;
    event.preventDefault();
    event.stopPropagation();
    const submitter = (event.nativeEvent as SubmitEvent).submitter ?? undefined;
    void confirm({ title: "Let more people read these files here?", message, confirmLabel: "Let them read it here", tone: "primary" }).then((ok) => {
      // A rung is saved as it is picked (ChooseForm): one turned down goes back to what is saved.
      if (!ok) return void (rung !== undefined && form.reset());
      const chosen = Object.assign(document.createElement("input"), { type: "hidden", name: "mirrorReadersChosen", value: "on" });
      form.append(chosen);
      // The submission reads the form as it is sent, so the choice goes with this one and no other.
      form.requestSubmit(submitter as HTMLButtonElement | undefined);
      chosen.remove();
    });
  };
  return (
    // No box of its own: the forms inside lay out as if it were not there.
    <div style={{ display: "contents" }} onSubmitCapture={onSubmitCapture}>
      {children}
    </div>
  );
}
