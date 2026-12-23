"use client";
import { useEffect, useState } from "react";
import NextLink from "next/link";
import { Plus } from "lucide-react";
import { Button, Card, Chip } from "@brand/react/controls";
import { Link } from "@brand/react/Link";
import { Alert } from "@brand/react/Notice";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { listSecretMeetings } from "@/lib/secret/client";
import { useSecretCapture } from "@/lib/secret/capture";
import { formatClock } from "@/lib/utils";

type Rows = Awaited<ReturnType<typeof listSecretMeetings>>;

const newSecretMeeting = (label: string) => (
  <Button asChild variant="primary" size="sm">
    <NextLink href="/?new=encrypted">
      <Plus aria-hidden="true" /> {label}
    </NextLink>
  </Button>
);

/** Opened here, with the key in memory. */
export function SecretMeetingsList() {
  const [rows, setRows] = useState<Rows | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { phase } = useSecretCapture();

  useEffect(() => {
    let alive = true;
    listSecretMeetings()
      .then((r) => {
        if (!alive) return;
        setRows(r);
        setError(null);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Couldn't load your encrypted meetings."));
    return () => {
      alive = false;
    };
  }, [phase]);

  if (error) {
    return (
      <Alert tone="danger" title="Couldn't load your encrypted meetings">
        {error}
      </Alert>
    );
  }
  if (!rows) return <p className="text-sm text-muted-foreground">Opening your meetings…</p>;

  if (rows.length === 0) {
    return (
      <Card className="flex flex-col items-start gap-3 p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-foreground">No encrypted meetings yet</h2>
        <p className="text-sm leading-relaxed text-muted">
          Choose the meeting tab and what is said is written down, then sealed. Only you can read it afterwards.
        </p>
        {newSecretMeeting("New encrypted meeting")}
      </Card>
    );
  }

  const sorted = [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return (
    <section aria-label="Your encrypted meetings" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Your meetings</h2>
        {newSecretMeeting("New encrypted meeting")}
      </div>
      <ReaderTimeline
        aria-label="Your meetings"
        order="descending"
        groupBy="none"
        timeFormat="datetime"
        events={sorted.map((m) =>
          "unreadable" in m
            ? {
                key: m.id,
                at: m.updatedAt,
                title: (
                  <Link asChild>
                    <NextLink href={`/encrypted?m=${m.id}`}>Can&apos;t be opened with your key</NextLink>
                  </Link>
                ),
              }
            : {
                key: m.id,
                at: m.startedAt,
                title: (
                  <span className="flex flex-wrap items-center gap-2">
                    <Link asChild>
                      <NextLink href={`/encrypted?m=${m.id}`}>{m.title || "Untitled meeting"}</NextLink>
                    </Link>
                    {m.state === "live" && <Chip tone="accent">Live</Chip>}
                  </span>
                ),
                children: <span className="tabular-nums">{formatClock(m.durationSec)}</span>,
              },
        )}
      />
    </section>
  );
}
