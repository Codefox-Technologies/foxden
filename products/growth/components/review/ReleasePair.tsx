"use client";

import { useState } from "react";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import { runCall, sendBackRefusal, sendBackWords, withChoices, type Call } from "./types";
import "./review.css";

/**
 * One press and no dialog asking again; Send back stands at the other end of the row, so a slip does not
 * release. It changes the control only: every release still passes its action's own checks (permission,
 * state, the fingerprint of what the card drew).
 */
export function ReleasePair({
  says,
  blocked = null,
  release,
  releaseLabel = "Release",
  busyLabel = "Releasing…",
  failWords = "Not released",
  sendBack,
  reasonMax,
  stays,
  quiet = false,
}: {
  /** The outline button: the pair stands in a list of cards whose view keeps its own primary. */
  quiet?: boolean;
  says: string;
  /** Why it cannot go as it is: said instead, and Release is off. */
  blocked?: string | null;
  release: Call;
  releaseLabel?: string;
  busyLabel?: string;
  failWords?: string;
  /** Null where there is nothing to send back (people a tool changed, waiting to be let in). */
  sendBack: Call | null;
  /** The longest reason this kind's send back takes; needed with `sendBack`. */
  reasonMax?: number;
  /** What stays as it is when it goes back ("The blog stays as it is."); needed with `sendBack`. */
  stays?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [back, setBack] = useState(false);
  // Every action behind the pair revalidates its own page, so the card leaves as the page draws again.
  const go = async () => {
    if (busy || blocked) return;
    setBusy(true);
    try {
      const done = await answerOf(runCall(release));
      if (done.error) toastError(failWords, done.error);
      else toast(done.notice ?? "Released.", { tone: "success" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="growth-release-pair">
      {blocked ? (
        <p className="growth-release-says growth-review-blocked" role="status">
          {blocked}
        </p>
      ) : (
        <p className="growth-release-says">{says}</p>
      )}
      <div className="growth-release-acts">
        {sendBack ? (
          <Button type="button" variant="secondary" onClick={() => setBack(true)}>
            <Icon name="undo-2" />
            Send back
          </Button>
        ) : null}
        <Button type="button" variant={quiet ? "secondary" : "primary"} className="growth-release-go" loading={busy} loadingLabel={busyLabel} disabled={Boolean(blocked)} onClick={() => void go()}>
          <Icon name="check" />
          {releaseLabel}
        </Button>
      </div>
      {sendBack ? <SendBackDialog open={back} onOpenChange={setBack} call={sendBack} max={reasonMax} stays={stays ?? ""} /> : null}
    </div>
  );
}

export function SendBackDialog({ open, onOpenChange, call, max, stays }: { open: boolean; onOpenChange: (open: boolean) => void; call: Call; max?: number; stays: string }) {
  const [busy, setBusy] = useState(false);
  const send = async (reason: string) => {
    setBusy(true);
    try {
      const done = await answerOf(runCall(withChoices(call, { reason })));
      if (done.error) toastError("Not sent back", done.error);
      else {
        toast(done.notice ?? "Sent back.", { tone: "success" });
        onOpenChange(false);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Send it back</DialogTitle>
        <DialogDescription>{stays}</DialogDescription>
        {open ? <SendBackForm max={max} busy={busy} onSend={(reason) => void send(reason)} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A reason missing or over the kind's limit is refused before anything is sent. Without a reason (a held
 * journey's "Leave them out") it asks only whether to do it.
 */
export function SendBackForm({
  max,
  chips = [],
  reason = true,
  label = "Send back",
  sentence = "Whoever asked reads it and tries again.",
  busy = false,
  onSend,
  onCancel,
}: {
  max?: number;
  chips?: readonly string[];
  reason?: boolean;
  label?: string;
  sentence?: string;
  busy?: boolean;
  onSend: (reason: string) => void;
  onCancel: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [text, setText] = useState("");
  const said = sendBackWords(picked, text);
  const refusal = reason ? sendBackRefusal(said, { required: true, max, chips: chips.length > 0 }) : null;
  // What the field may still take once the chips' words are counted.
  const room = max === undefined ? undefined : Math.max(0, max - sendBackWords(picked, "").length - (picked.length ? 2 : 0));
  return (
    <form
      className="growth-review-back"
      onSubmit={(event) => {
        event.preventDefault();
        if (!refusal && !busy) onSend(said);
      }}
    >
      {reason ? (
        <>
          <div className="growth-review-back-head">
            <b>What should change?</b>
            <span>{sentence}</span>
          </div>
          {chips.length ? (
            <div className="growth-review-chips">
              {chips.map((c) => (
                <ToggleButton key={c} size="sm" pressed={picked.includes(c)} onPressedChange={(on) => setPicked((list) => (on ? [...list, c] : list.filter((x) => x !== c)))}>
                  {c}
                </ToggleButton>
              ))}
            </div>
          ) : null}
          <Textarea aria-label="Your reason" rows={2} autoGrow showCount={room !== undefined} softLimit maxLength={room} value={text} onValueChange={setText} placeholder="Say what to change, such as: Move it to Tuesday." autoFocus />
          {said && refusal ? (
            <p className="growth-review-blocked" role="status">
              {refusal}
            </p>
          ) : null}
        </>
      ) : (
        <p className="growth-review-back-head">
          <b>{label}?</b>
          <span>{sentence}</span>
        </p>
      )}
      <div className="growth-review-back-acts">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={Boolean(refusal)} loading={busy} loadingLabel="Sending back…">
          {label}
        </Button>
      </div>
    </form>
  );
}
