"use client";
import type { AiRunView } from "@/lib/client/types";
// One rendering of a run's supporting sources, shared by the assistance panel
// and the Sources disclosure on a sent agent reply.
export function Citations({
  citations,
}: {
  citations: AiRunView["citations"];
}) {
  return (
    <div className="ai-evidence">
      <h5>Supporting sources</h5>
      {citations.map((citation) => (
        <blockquote key={citation.chunkId}>
          <a
            href={`/knowledge?version=${citation.versionId}`}
            target="_blank"
            rel="noreferrer"
          >
            {citation.title} · version {citation.versionNumber}
          </a>
          <span>
            {citation.page ? `Page ${citation.page}` : "Text excerpt"} · opens
            internal source in a new tab
          </span>
          <p>{citation.quote}</p>
        </blockquote>
      ))}
    </div>
  );
}
