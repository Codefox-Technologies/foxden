import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { CHANGE_WORDS, changeSummary, type ContactChangeRow } from "@/lib/audience/bulk";
import { leftAloneNote } from "@/lib/audience/consent";
import { count, figure } from "@/lib/audience/words";
import { managedInFennecCount } from "@/lib/fennec/words";

export function ContactChanges({ changes }: { changes: ContactChangeRow[] }) {
  if (changes.length === 0) return null;
  const running = changes.some((c) => c.state === "running");
  return (
    <div className="growth-stack">
      <AutoRefresh everyMs={3000} active={running} />
      {changes.map((c) =>
        c.state === "running" ? (
          <Alert key={c.id} tone="info" title={`${CHANGE_WORDS[c.kind].doing} ${count(c.matched, "contact", "contacts")}`}>
            <Progress label={`${figure(c.read)} of ${figure(c.matched)} done. It goes on in the background; the bell says when it is done.`} value={c.read} max={Math.max(1, c.matched)} />
          </Alert>
        ) : c.state === "failed" ? (
          <Alert key={c.id} tone="danger" title={`Stopped: ${changeSummary(c)}`}>
            {c.error} It stopped <LocalTime at={c.finishedAt ?? c.createdAt} format="relative" />; nothing it changed was undone.
          </Alert>
        ) : (
          <Alert key={c.id} tone="success" title={`Done: ${changeSummary(c)}`}>
            The filter matched {count(c.matched, "contact", "contacts")}
            {c.changed + c.inFennec + c.leftTheirOwn + c.leftConfirming < c.read ? "; the rest were that way already" : ""}.{" "}
            {c.inFennec ? `${managedInFennecCount(c.inFennec, c.read, null)} ` : ""}
            {leftAloneNote({ theirOwn: c.leftTheirOwn, confirming: c.leftConfirming }) ? `${leftAloneNote({ theirOwn: c.leftTheirOwn, confirming: c.leftConfirming })} ` : ""}
            Finished <LocalTime at={c.finishedAt ?? c.createdAt} format="relative" />.
          </Alert>
        ),
      )}
    </div>
  );
}
