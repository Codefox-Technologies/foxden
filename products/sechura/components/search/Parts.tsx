import type { SnippetPart } from "@/lib/core/search/search";

/** Rendered as text, never as HTML. */
export function Parts({ parts }: { parts: SnippetPart[] }) {
  return <>{parts.map((p, i) => (p.match ? <mark key={i} className="wl-hit">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}
