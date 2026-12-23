"use client";
import { useEffect, useState, type ReactNode } from "react";
import { api, errorMessage } from "@/lib/client/api";
import { Card, Chip } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { ErrorNotice } from "../ErrorNotice";

/** One card's settings, read once when it opens and replaced by whatever a save answers. */
export function useSettings<T>(path: string, userId: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    api<T>(path, { headers: { "X-Communications-User": userId } }).then(
      (next) => {
        if (!live) return;
        setError("");
        setData(next);
      },
      (failure) => live && setError(errorMessage(failure)),
    );
    return () => {
      live = false;
    };
  }, [path, userId, turn]);
  return { data, setData, error, reload: () => setTurn((n) => n + 1) };
}

/** What a card draws until its settings have arrived: its shape, or why they did not. */
export function CardPending({ title, error, reload }: { title: string; error: string; reload: () => void }) {
  if (error)
    return (
      <Card role="region" aria-label={title} title={title}>
        <ErrorNotice retryLabel={`Reload ${title}`} onRetry={reload}>
          {error}
        </ErrorNotice>
      </Card>
    );
  return (
    <Loading label={`Loading ${title}`}>
      <SkeletonCard lines={5} />
    </Loading>
  );
}

/** Colour is never the only cue, so each tone carries its own glyph. */
export type StateTone = "success" | "warning" | "danger" | "quiet";
const GLYPH: Record<StateTone, IconName> = { success: "circle-check", warning: "warning", danger: "alert", quiet: "circle-dashed" };

export function StateChip({ tone, children }: { tone: StateTone; children: ReactNode }) {
  return (
    <Chip size="sm" tone={tone} icon={<Icon name={GLYPH[tone]} size={12} />}>
      {children}
    </Chip>
  );
}

export const updates = (n: number) => `${n} ${n === 1 ? "update" : "updates"}`;
