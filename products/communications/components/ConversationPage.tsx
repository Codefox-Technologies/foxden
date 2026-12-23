"use client";
import { useState } from "react";
import { write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type { ConversationPage } from "@/lib/knowledge/pages";
import { Button } from "@/packages/brand/react/controls";
import { madeInApp } from "@/packages/brand/react/made-in-app";
import { AppAction, AppRecord } from "@/packages/brand/react/OtherApp";
import { toastError } from "@/packages/brand/react/Toaster";

/** Whether the answer here is worth a page: asked again when the conversation moves, and rarely otherwise. */
export function useConversationPage(id: string, version: number, headers: Record<string, string>) {
  const [refresh, setRefresh] = useState(0);
  const { data } = usePoll<ConversationPage>(`/conversations/${id}/page`, refresh + version, headers, 60_000, false);
  return { view: data, reload: () => setRefresh((n) => n + 1) };
}

/** The page begun from this answer, until Support answers from it. */
export function PageStrip({ page, inboxId, manages }: { page: ConversationPage["page"]; inboxId: string; manages: boolean }) {
  if (!page) return null;
  const use = `/knowledge?source=new&page=${encodeURIComponent(page.id)}&title=${encodeURIComponent(page.title)}&inbox=${inboxId}`;
  return (
    <div className="page-strip">
      <AppRecord
        app="library"
        size="sm"
        name={page.title}
        detail="Written up from here"
        href={page.url}
        action={manages ? <Button asChild size="xs"><a href={use}>Answer from it</a></Button> : undefined}
      />
    </div>
  );
}

/** No approved source covered the question and a person answered it: the answer becomes a page of theirs. */
export function WriteUp({ conversationId, headers, made }: { conversationId: string; headers: Record<string, string>; made: () => void }) {
  const [busy, setBusy] = useState(false);
  async function press() {
    setBusy(true);
    try {
      const page = await write<{ title: string; url: string }>(`/conversations/${conversationId}/page`, {}, "POST", headers);
      madeInApp({ app: "library", says: "Your answer is a page now, in your own space", name: page.title, href: page.url });
      made();
    } catch (error) {
      toastError("The page was not made", error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AppAction app="library" variant="ghost" className="write-up" disabled={busy} title="No approved source covered this question. Write your answer up, and the next one can come from it." onClick={() => void press()}>
      Write it up
    </AppAction>
  );
}
