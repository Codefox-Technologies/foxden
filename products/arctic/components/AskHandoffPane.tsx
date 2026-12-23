"use client";
import { useState } from "react";
import { ExternalLink, MessageSquare } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { ASSISTANT_DRAFT_MAX, assistantHandoffUrl } from "@/lib/assistant";

/**
 * An ordinary anchor, so modifier keys work, and `noopener` keeps the chat from reaching back into this page.
 * The chat never sends the draft by itself.
 */
export function AskHandoffPane({
  meetingId,
  chatUrl,
  name,
}: {
  meetingId: string;
  chatUrl: string;
  name?: string;
}) {
  const [draft, setDraft] = useState("");
  const target = name ?? "the assistant";
  // Throws on a meeting id the chat would refuse: a bug in the caller.
  const href = assistantHandoffUrl(chatUrl, meetingId, draft);

  return (
    <div className="flex h-full flex-col items-center justify-center px-4 py-8 text-center sm:px-7">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-accent-soft">
        <MessageSquare className="h-5 w-5 text-accent" />
      </div>
      <p className="max-w-[320px] text-sm leading-relaxed text-muted">
        Questions about this meeting are asked in {target}, with the meeting attached. It can read the notes
        once they are finished.
      </p>
      <textarea
        rows={3}
        value={draft}
        maxLength={ASSISTANT_DRAFT_MAX}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="What do you want to ask? (optional)"
        aria-label={`First message to ${target}`}
        className="mt-4 w-full max-w-[420px] resize-none rounded-lg border border-border bg-surface-2 px-3.5 py-2 text-sm leading-relaxed text-foreground outline-none focus:border-border-strong focus:ring-2 focus:ring-focus-ring"
      />
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClass({ variant: "primary", className: "mt-3" })}
      >
        Ask {name ?? "the assistant"}
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </div>
  );
}
