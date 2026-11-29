"use client";
/** Who is looking at a page's comments, asked once per browser tab: their own comments and threads are theirs to change. */
import { useEffect, useState } from "react";
import { commentViewerAction } from "@/app/(app)/p/[id]/comments/actions";

let asked: Promise<{ id: string; name: string } | null> | null = null;

export function useCommentViewer(): { id: string; name: string } | null {
  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let current = true;
    asked ??= commentViewerAction().catch(() => null);
    void asked.then((who) => current && setMe(who));
    return () => {
      current = false;
    };
  }, []);
  return me;
}
