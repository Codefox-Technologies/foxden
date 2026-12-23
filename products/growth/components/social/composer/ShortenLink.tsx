"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";

type Answer = { error?: string; notice?: string };

export interface ShortInfo {
  code: string;
  to: string;
  clicks: number;
}

/**
 * Each changes the saved post (a version bump), so it is offered only while nothing on the page is
 * unsaved.
 */
export function ShortenLink({ postId, version, short, canShorten, saved, shorten, unshorten }: { postId: string; version: number; short: ShortInfo | null; canShorten: boolean; saved: boolean; shorten: (id: string, input: { version: number }) => Promise<Answer>; unshorten: (id: string, version: number) => Promise<Answer> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (task: () => Promise<Answer>) =>
    start(async () => {
      const done = await answerOf(task());
      if (done.error) toast(done.error, { tone: "danger" });
      else toast(done.notice ?? "Done.", { tone: "success" });
      router.refresh();
    });
  if (short)
    return (
      <p className="growth-cmp-short">
        <span>
          Short link go/{short.code}, to {short.to}. {short.clicks === 1 ? "1 click" : `${short.clicks.toLocaleString("en-GB")} clicks`} so far.
        </span>
        {saved ? (
          <Button type="button" size="sm" variant="ghost" loading={pending} onClick={() => run(() => unshorten(postId, version))}>
            Use the full address again
          </Button>
        ) : null}
      </p>
    );
  if (!canShorten) return null;
  return (
    <span>
      <Button type="button" size="sm" variant="ghost" loading={pending} disabled={!saved} title={saved ? undefined : "Save first"} onClick={() => run(() => shorten(postId, { version }))} leading={<Icon name="link-2" />}>
        Shorten
      </Button>
    </span>
  );
}

export function ShortenWords({ postId, version, saved, count, run: act }: { postId: string; version: number; saved: boolean; count: number; run: (id: string, version: number) => Promise<Answer> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (!count) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      loading={pending} disabled={!saved}
      onClick={() =>
        start(async () => {
          const done = await answerOf(act(postId, version));
          if (done.error) toast(done.error, { tone: "danger" });
          else toast(done.notice ?? "Done.", { tone: "success" });
          router.refresh();
        })
      }
      leading={<Icon name="link-2" />}
    >
      Shorten the addresses in the words
    </Button>
  );
}
