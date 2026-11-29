"use client";

import Link from "next/link";
import { useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ListBand } from "@/components/shell/ListBand";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { setPageWatchAction, setSpaceWatchAction } from "@/app/(app)/settings/notification-actions";
import type { Watching } from "@/lib/watches/read";
import styles from "@/components/settings/NotificationChoices.module.css";

/** Settings, Notifications: everything you watch that you can still read, each with Stop watching. */
export function WatchingList({ watching }: { watching: Watching }) {
  const [pending, start] = useTransition();
  const stop = (run: () => Promise<{ error?: string; notice?: string }>) =>
    start(async () => {
      try {
        const result = await run();
        if (result.error) toastError("Could not stop watching it", new Error(result.error));
        else if (result.notice) toast(result.notice);
      } catch (error) {
        toastError("Could not stop watching it", error);
      }
    });
  const count = watching.pages.length + watching.spaces.length;
  if (count === 0) return <EmptyState title="You watch nothing yet" hint="Open a page or a space and press the bell in its head. Its changes then reach you as Pages you watch." />;
  return (
    <div className="lib-stack lib-setting-body">
      <p className="lib-lede">Changes to these reach you as Pages you watch.</p>
      <div className="lib-card-list">
        <ListBand label="What you watch" count={count} one="thing" many="things" />
        <ul className={styles.watching} aria-label="What you watch">
          {watching.spaces.map((s) => (
            <li key={s.id} className={styles.watched}>
              <span className={styles.watchedWhat}>
                <Link href={`/s/${s.slug}`}>{s.name}</Link>
                <span className="fx-hint">Every page in the space</span>
              </span>
              <Button size="sm" variant="ghost" disabled={pending} aria-label={`Stop watching ${s.name}`} onClick={() => stop(() => setSpaceWatchAction(s.id, false))}>
                Stop watching
              </Button>
            </li>
          ))}
          {watching.pages.map((p) => (
            <li key={p.id} className={styles.watched}>
              <span className={styles.watchedWhat}>
                <Link href={`/p/${p.id}`}>{p.title}</Link>
                <span className="fx-hint">{p.mode === "branch" ? `With everything inside it, in ${p.space}` : `In ${p.space}`}</span>
              </span>
              <Button size="sm" variant="ghost" disabled={pending} aria-label={`Stop watching ${p.title}`} onClick={() => stop(() => setPageWatchAction(p.id, "stopped"))}>
                Stop watching
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
