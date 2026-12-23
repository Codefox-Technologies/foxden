import type { DroppedReference } from "@/lib/db/schema";
import { READER_FIELDS } from "@/lib/artifacts/parse";

const WHY: Record<DroppedReference["why"], string> = {
  "other-origin": "another site",
  missing: "not in the page",
  unsupported: "not a file an interactive page can use there",
};

/** What a frame leaves out when it shows the artifact (design §10: the author is told at save time). */
export function DroppedList({ dropped }: { dropped: DroppedReference[] }) {
  return (
    <ul>
      {dropped.map((d) => (
        <li key={d.ref}>
          <code>{d.ref}</code> ({WHY[d.why]})
        </li>
      ))}
    </ul>
  );
}

export interface SaveNotesInput {
  version: number;
  credentialFlagged: boolean;
  dropped: DroppedReference[];
  unnamed: string[];
  byPath: string[];
  unknownReaderFields: string[];
}

/** What a save read from the artifact and will not show or load, said once, beside the save. */
export function SaveNotes({ saved }: { saved: SaveNotesInput }) {
  const notes = [
    saved.credentialFlagged && <p key="flag">It holds something shaped like a credential, so it is flagged and cannot leave Documents until the value is removed. Rotate that credential.</p>,
    saved.dropped.length > 0 && (
      <div key="dropped">
        <p>Shown without what these name, since an interactive page loads nothing from outside itself:</p>
        <DroppedList dropped={saved.dropped} />
      </div>
    ),
    saved.unknownReaderFields.length > 0 && (
      <p key="fields">
        Only these reader fields are filled: {READER_FIELDS.join(", ")}. Not filled: {saved.unknownReaderFields.join(", ")}.
      </p>
    ),
    saved.unnamed.length > 0 && <p key="unnamed">Kept, but nothing in the page names them, so they never load: {saved.unnamed.join(", ")}.</p>,
    saved.byPath.length > 0 && (
      <p key="by-path">
        Not named in the page, but its script can load each by its path, and so can anyone the page is shown to: {saved.byPath.join(", ")}. Leave out of the folder what a reader should not have.
      </p>
    ),
  ].filter(Boolean);
  if (!notes.length) return null;
  return (
    <div className="lib-banner lib-artifact-notes" role="status" aria-label={`What version ${saved.version} leaves out`}>
      {notes}
    </div>
  );
}
