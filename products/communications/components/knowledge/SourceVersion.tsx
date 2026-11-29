"use client";
import { useEffect, useRef, useState } from "react";
import remarkBreaks from "remark-breaks";
import { errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type {
  KnowledgeChunk,
  KnowledgeSource,
  KnowledgeVersion,
  KnowledgeVersionEvent,
  StaffWorkspace,
} from "@/lib/client/types";
import { PublicationForm } from "./PublicationForm";
import { StateChip, versionTone } from "./SourceList";
import { MarkdownText } from "../Markdown";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Button, Card, Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { Icon } from "@/packages/brand/react/icons";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
type VersionPage = {
  version: KnowledgeVersion;
  chunks: KnowledgeChunk[];
  nextOffset: number | null;
  history: KnowledgeVersionEvent[];
};
/* A superseded event is recorded against whoever published the version that
   replaced it. The tone is the library's event vocabulary (neutral, success,
   danger), which is all a timeline event carries — the state's own six-way
   colour lives on the chip above, where it means the version's state rather
   than this event's outcome. */
const EVENT: Record<
  KnowledgeVersionEvent["state"],
  { verb: string; tone: "neutral" | "success" | "danger"; icon: "file-plus" | "circle-check" | "history" | "ban" }
> = {
  draft: { verb: "Imported", tone: "neutral", icon: "file-plus" },
  published: { verb: "Published", tone: "success", icon: "circle-check" },
  superseded: { verb: "Replaced", tone: "neutral", icon: "history" },
  withdrawn: { verb: "Withdrawn", tone: "danger", icon: "ban" },
};
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
/** The browser's own zone, which `Timeline` names once above the events. */
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
function period(from: string | null, until: string | null): string {
  if (!from) return "not set";
  return `${stamp.format(new Date(from))} → ${until ? stamp.format(new Date(until)) : "no expiry"}`;
}
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
export function SourceVersion({
  source,
  versionId,
  chunk,
  published,
  workspace,
  refresh,
  updated,
  reload,
}: {
  source: KnowledgeSource;
  versionId: string;
  /** A search hit's chunk ordinal: open its text page and bring it into view. */
  chunk?: string | null;
  published: KnowledgeVersion | null;
  workspace: StaffWorkspace;
  refresh: number;
  updated: () => void;
  reload: () => Promise<void>;
}) {
  const found = chunk && /^\d+$/.test(chunk) ? Number(chunk) : null;
  const [offset, setOffset] = useState(
    found === null ? 0 : Math.floor(found / 10) * 10,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const headers = { "X-Communications-User": workspace.user.id };
  const content = usePoll<VersionPage>(
    `/knowledge/versions/${versionId}?offset=${offset}`,
    refresh,
    headers,
  );
  const textHeading = useRef<HTMLSpanElement>(null);
  const focusText = useRef(false);
  useEffect(() => {
    if (content.data && focusText.current) {
      // The heading itself takes focus, so a screen reader says "Extracted
      // text, heading" after a page turn; SectionHead draws the <h3>, so it is
      // reached from the title inside it.
      const heading = textHeading.current?.closest<HTMLElement>("h1, h2, h3, h4");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
      focusText.current = false;
    }
  }, [content.data]);
  const foundChunk = useRef<HTMLDivElement>(null);
  const hasFound = !!content.data?.chunks.some((c) => c.ordinal === found);
  useEffect(() => {
    if (hasFound)
      foundChunk.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [hasFound]);
  const version = content.data?.version;
  /* A whole pane that is gone draws the suite's EmptyState, the way
     ConversationThread and WorkspaceGate already do; these two were the last
     to hand-roll a heading and a paragraph (see ErrorNotice.tsx).

     The two moments differ on purpose. A version that belongs to another
     source is a wrong address, not a breakage — `notFound`, whose fox hides.
     A version the server would not return is `error`, whose fox tumbles. */
  // A source/version mismatch is never allowed to become a publication target.
  if (version && version.sourceId !== source.id)
    return (
      <div className="knowledge-message">
        <EmptyState
          moment="notFound"
          title="Version unavailable"
          hint="Choose a version belonging to this source."
        />
      </div>
    );
  if (!content.data)
    return (
      <div className="knowledge-message">
        {content.error ? (
          <EmptyState
            moment="error"
            title="Version unavailable"
            hint={errorMessage(content.error)}
            action={
              <Button type="button" onClick={updated}>
                Try again
              </Button>
            }
          />
        ) : (
          <Loading label="Loading extracted text">
            <SkeletonCard lines={6} />
          </Loading>
        )}
      </div>
    );
  const { chunks, nextOffset } = content.data;
  async function withdraw() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await write(
        `/knowledge/versions/${versionId}/withdraw`,
        { expectedRevision: source.revision },
        "POST",
        headers,
      );
      toast(`Version ${version!.number} withdrawn. Replies stop using it now.`);
      updated();
    } catch (error) {
      setError(errorMessage(error));
      toastError(`Could not withdraw version ${version!.number}`, error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section
        className="knowledge-version-meta"
        data-tone={versionTone(version!)}
        aria-label="Version details"
      >
        {/* The record's own head: the object's name with its state chip, then
            its key facts (canon §4.1, the record composition). `SectionHead`
            owns the title, the aside and the trailing slot, so the two chips
            and the download no longer need a flex row of their own. */}
        <SectionHead
          as="h3"
          title={`Version ${version!.number}`}
          aside={
            version!.state === "draft"
              ? "Not used in replies until a manager publishes it."
              : version!.audience === "internal"
                ? "Staff only. Never used as evidence for visitor replies."
                : version!.state === "published"
                  ? "Only available during its effective period."
                  : "This version is no longer available as reply evidence."
          }
          actions={
            <>
              <StateChip version={version!} size="default" />
              <Chip tone="neutral" icon={<Icon name={version!.audience === "external" ? "globe" : "lock"} size={14} />}>
                {version!.audience === "external" ? "External" : "Internal"}
              </Chip>
            </>
          }
        />
        <div className="version-meta-body">
          {/* Who moved this version, what they did and when: the library's
              timeline, which names its zone once above the events rather than
              under every one. */}
          <Timeline
            aria-label="History"
            timeZone={HERE}
            timeFormat="datetime"
            empty="Nothing has happened to this version yet."
          >
            {content.data.history.map((event, index) => (
              <TimelineEvent
                key={index}
                at={event.at}
                title={EVENT[event.state].verb}
                tone={EVENT[event.state].tone}
                icon={<Icon name={EVENT[event.state].icon} size={12} />}
                by={event.actorName}
              >
                {event.state === "published"
                  ? `Effective ${period(event.effectiveFrom, event.effectiveUntil)}`
                  : null}
              </TimelineEvent>
            ))}
          </Timeline>
          <Facts
            className="version-facts"
            items={[
              {
                label: "Original file",
                value: (
                  <>
                    <span className="version-facts-file">{version!.filename}</span>
                    <span className="version-facts-size">
                      {size(version!.byteLength)} · {version!.mediaType}
                    </span>
                    <Button
                      asChild
                      size="sm"
                      leading={<Icon name="download" size={16} />}
                    >
                      <a
                        href={`/api/knowledge/versions/${version!.id}/original`}
                        download={version!.filename}
                      >
                        Download file
                      </a>
                    </Button>
                  </>
                ),
              },
              {
                label: "Effective period",
                value: version!.effectiveFrom
                  ? period(version!.effectiveFrom, version!.effectiveUntil)
                  : null,
              },
            ]}
          />
        </div>
      </section>
      <section className="knowledge-text" aria-label="Extracted text">
        <SectionHead
          as="h3"
          title={
            <span ref={textHeading}>Extracted text</span>
          }
          aside="Review the text that will be used. Formatting may differ from the original file."
        />
        {/* The import pipeline wrote this text, not a person, and canon §7.6
            gives anything a machine produced one voice: a single Fragment Mono
            sentence saying who wrote it, then what and when. No dots — the
            owner retired the dotted rule on 2 November. */}
        <MachineLine
          by="Machine extracted"
          when={stamp.format(new Date(version!.createdAt))}
          dateTime={version!.createdAt}
        >
          from {version!.filename}, {size(version!.byteLength)} of {version!.mediaType}
        </MachineLine>
        {chunks.map((chunk) => (
          <div
            className={`knowledge-chunk ${chunk.ordinal === found ? "is-found" : ""}`}
            key={chunk.id}
            ref={chunk.ordinal === found ? foundChunk : undefined}
          >
            {chunk.page !== null && (
              <span className="knowledge-page-label">Page {chunk.page}</span>
            )}
            <MarkdownText className="knowledge-chunk-text" remarkPlugins={[remarkBreaks]}>
              {chunk.text}
            </MarkdownText>
          </div>
        ))}
        <nav className="knowledge-pagination" aria-label="Extracted text pages">
          <Button
            type="button"
            size="sm"
            leading={<Icon name="chevron-left" size={16} />}
            disabled={offset === 0}
            onClick={() => {
              focusText.current = true;
              setOffset(Math.max(0, offset - 10));
            }}
          >
            Previous text
          </Button>
          <span>Text page {Math.floor(offset / 10) + 1}</span>
          <Button
            type="button"
            size="sm"
            trailing={<Icon name="chevron-right" size={16} />}
            disabled={nextOffset === null}
            onClick={() => {
              focusText.current = true;
              setOffset(nextOffset!);
            }}
          >
            Next text
          </Button>
        </nav>
      </section>
      {workspace.user.role === "admin" && version!.state === "draft" && (
        <PublicationForm
          key={versionId}
          source={source}
          version={version!}
          published={published}
          userId={workspace.user.id}
          updated={updated}
          reload={reload}
        />
      )}
      {workspace.user.role === "admin" &&
        ["draft", "published"].includes(version!.state) && (
          <Card
            className="knowledge-withdraw"
            title="Withdraw this version"
            subtitle="Remove it from use immediately. Its text stays in version history."
          >
            {/* In the body rather than the card's `action` slot: this is the one
                thing the card is for, and a head action reads as a shortcut. */}
            <div className="knowledge-withdraw-body">
              <Button type="button" loading={busy} loadingLabel="Withdrawing…" onClick={withdraw}>
                Withdraw version
              </Button>
              {error && (
                <Alert
                  tone="danger"
                  size="sm"
                  live="assertive"
                  action={
                    <Button
                      type="button"
                      size="sm"
                      onClick={async () => {
                        try {
                          await reload();
                          setError("");
                        } catch (failure) {
                          setError(errorMessage(failure));
                          toastError("Could not reload", failure);
                        }
                      }}
                    >
                      Reload source
                    </Button>
                  }
                >
                  {error}
                </Alert>
              )}
            </div>
          </Card>
        )}
    </>
  );
}
