"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import { usePoll } from "@/lib/client/poll";
import type {
  KnowledgeSource,
  KnowledgeSourceSummary,
  KnowledgeVersion,
  StaffWorkspace,
} from "@/lib/client/types";
import { WorkspaceGate } from "../WorkspaceGate";
import { AppShell } from "../AppShell";
import { SourceList, StateChip } from "./SourceList";
import { SourceEditor } from "./SourceEditor";
import { SourceVersion } from "./SourceVersion";
import { VersionTimeline } from "./VersionTimeline";
import "./knowledge.css";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
/** One way back from every pane of the detail, in PageHeader's own slot. */
const BACK = { href: "/knowledge", label: "Back to sources" } as const;
type SourcePage = {
  items: KnowledgeSourceSummary[];
  nextCursor: string | null;
};
export function KnowledgeWorkspace() {
  return (
    <WorkspaceGate>
      {(workspace) => <KnowledgeSession key={workspace.user.id} workspace={workspace} />}
    </WorkspaceGate>
  );
}
function KnowledgeSession({ workspace }: { workspace: StaffWorkspace }) {
  const router = useRouter();
  const query = useSearchParams();
  const selected = query.get("source");
  const versionId = query.get("version");
  const chunk = query.get("chunk");
  const headers = { "X-Communications-User": workspace.user.id };
  const [refresh, setRefresh] = useState(0);
  const queue = usePoll<SourcePage>("/knowledge", refresh, headers);
  const [extra, setExtra] = useState<SourcePage>();
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState("");
  const versionOnly = usePoll<{ version: KnowledgeVersion }>(
    !selected && versionId
      ? `/knowledge/versions/${encodeURIComponent(versionId)}`
      : null,
    refresh,
    headers,
  );
  useEffect(() => {
    if (selected || !versionOnly.data) return;
    let cancelled = false;
    void api<StaffWorkspace>("/workspace")
      .then((current) => {
        if (!cancelled && current.user.id === workspace.user.id)
          router.replace(
            `/knowledge?source=${versionOnly.data!.version.sourceId}&version=${versionOnly.data!.version.id}`,
            { scroll: false },
          );
      })
      .catch((error) => {
        if (!cancelled) setLinkError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [selected, versionOnly.data, router, workspace.user.id]);
  const items = [
    ...(queue.data?.items ?? []),
    ...(extra?.items.filter(
      (item) => !queue.data?.items.some((first) => first.id === item.id),
    ) ?? []),
  ].filter(
    (item) =>
      workspace.user.role === "admin" ||
      workspace.inboxes.some((inbox) => inbox.id === item.inboxId),
  );
  const cursor = extra ? extra.nextCursor : queue.data?.nextCursor;
  function updated() {
    setRefresh((n) => n + 1);
    setExtra(undefined);
  }
  async function more() {
    if (!cursor || busy) return;
    setBusy(true);
    try {
      const page = await api<SourcePage>(`/knowledge?cursor=${cursor}`, {
        headers,
      });
      setExtra((old) => ({
        items: [...(old?.items ?? []), ...page.items],
        nextCursor: page.nextCursor,
      }));
    } catch (error) {
      // From the foot of the register, where its own notice (at its head) is out of sight.
      toastError("More sources did not load.", error);
    } finally {
      setBusy(false);
    }
  }
  function saved(source: KnowledgeSource) {
    updated();
    router.push(
      `/knowledge?source=${source.id}&version=${source.versions[0].id}`,
      { scroll: false },
    );
  }
  return (
    <AppShell workspace={workspace}>
      <div className="page-scroll">
        {!selected && !versionId ? (
          <SourceList
            workspace={workspace}
            items={
              queue.error instanceof ApiError &&
              [401, 403, 404].includes(queue.error.status)
                ? []
                : items
            }
            loading={!queue.data && !queue.error}
            // Only before the first answer; a refresh that fails after it is the poll's toast (usePoll).
            error={queue.error && !queue.data ? errorMessage(queue.error) : ""}
            retry={updated}
            more={!!cursor}
            loadMore={more}
            busy={busy}
          />
        ) : selected ? (
          <section className="page knowledge-detail" key={selected}>
            {selected === "new" ? (
              workspace.user.role === "admin" ? (
                <>
                <PageHeader
                  back={BACK}
                  eyebrow="Knowledge"
                  title="Add source"
                  description="A page or a file. You review its text before any of it can support a reply."
                />
                <SourceEditor
                  workspace={workspace}
                  page={query.get("page") ? { id: query.get("page")!, title: query.get("title") ?? "The page you wrote", inboxId: query.get("inbox") ?? undefined } : undefined}
                  saved={saved}
                  reload={async () => {}}
                  cancel={() => router.push("/knowledge", { scroll: false })}
                />
                </>
              ) : (
                /*
                 * For a member the new-source form is not at this address, so this is `notFound`, not
                 * `error`: absent and forbidden read alike.
                 */
                <>
                  <PageHeader back={BACK} eyebrow="Knowledge" title="Add source" />
                  <div className="knowledge-message">
                    <EmptyState
                      moment="notFound"
                      title="For people who can manage Support"
                      hint="Browse your sources from the register."
                    />
                  </div>
                </>
              )
            ) : (
              <SelectedSource
                id={selected}
                versionId={versionId}
                chunk={chunk}
                workspace={workspace}
                refresh={refresh}
                updated={updated}
                saved={saved}
              />
            )}
          </section>
        ) : (
          <section className="page knowledge-detail">
            <div className="knowledge-message">
              {versionOnly.error || linkError ? (
                <EmptyState
                  moment="error"
                  title="Version unavailable"
                  hint={
                    versionOnly.error
                      ? errorMessage(versionOnly.error)
                      : linkError
                  }
                  action={
                    <Button asChild>
                      <Link href="/knowledge">Back to sources</Link>
                    </Button>
                  }
                />
              ) : (
                <p role="status">Opening source version…</p>
              )}
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
function SelectedSource({
  id,
  versionId,
  chunk,
  workspace,
  refresh,
  updated,
  saved,
}: {
  id: string;
  versionId: string | null;
  chunk: string | null;
  workspace: StaffWorkspace;
  refresh: number;
  updated: () => void;
  saved: (source: KnowledgeSource) => void;
}) {
  const router = useRouter();
  const headers = { "X-Communications-User": workspace.user.id };
  const [localRefresh, setLocalRefresh] = useState(0);
  const detail = usePoll<KnowledgeSource>(
    `/knowledge/${encodeURIComponent(id)}`,
    refresh + localRefresh,
    headers,
  );
  const [reloaded, setReloaded] = useState<KnowledgeSource>();
  const source =
    reloaded && (!detail.data || reloaded.revision > detail.data.revision)
      ? reloaded
      : detail.data;
  const [older, setOlder] = useState<{
    revision: number;
    versions: KnowledgeVersion[];
    before: number | null;
  }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function reload() {
    const result = await api<KnowledgeSource>(`/knowledge/${id}`, { headers });
    if (live.current) {
      setReloaded(result);
      setLocalRefresh((n) => n + 1);
      updated();
    }
  }
  const gone =
    detail.error instanceof ApiError &&
    [401, 403, 404].includes(detail.error.status);
  if (!source || gone)
    return (
      <div className="knowledge-message">
        {detail.error ? (
          <EmptyState
            moment={gone ? "notFound" : "error"}
            title="Source unavailable"
            hint={
              gone
                ? "This source may have been removed or be outside your inbox access."
                : errorMessage(detail.error)
            }
            action={
              <Button type="button" onClick={() => setLocalRefresh((n) => n + 1)}>
                Try again
              </Button>
            }
          />
        ) : (
          <Loading label="Loading source">
            <SkeletonCard lines={5} />
          </Loading>
        )}
      </div>
    );
  const extra = older?.revision === source.revision ? older : undefined;
  const versions = [...source.versions, ...(extra?.versions ?? [])];
  const before = extra ? extra.before : source.nextVersionBefore;
  const selectedVersion =
    versionId && versionId !== "new" ? versionId : source.versions[0]?.id;
  async function loadOlder() {
    if (!before || loadingOlder || !source) return;
    setLoadingOlder(true);
    setError("");
    try {
      const page = await api<KnowledgeSource>(
        `/knowledge/${id}?beforeVersion=${before}`,
        { headers },
      );
      if (live.current)
        setOlder((old) => ({
          revision: source.revision,
          versions: [
            ...(old?.revision === source.revision ? old.versions : []),
            ...page.versions,
          ],
          before: page.nextVersionBefore,
        }));
    } catch (error) {
      toastError("Could not load older versions", error);
      if (live.current) setError(errorMessage(error));
    } finally {
      if (live.current) setLoadingOlder(false);
    }
  }
  async function readAgain() {
    if (reading || !source) return;
    setReading(true);
    try {
      saved(await write<KnowledgeSource>("/knowledge/pages", { sourceId: source.id, expectedRevision: source.revision }, "POST", headers));
      toast("The page is read again.", { tone: "success", description: "It is a draft until a manager publishes it." });
    } catch (error) {
      toastError("The page was not read", error);
    } finally {
      if (live.current) setReading(false);
    }
  }
  return (
    <>
      <PageHeader
        back={BACK}
        eyebrow="Knowledge"
        title={source.title}
        state={source.publishedVersion ? <StateChip version={source.publishedVersion} size="default" /> : undefined}
        meta={[
          {
            key: "inbox",
            icon: <Icon name="inbox" size={14} />,
            label:
              workspace.inboxes.find((inbox) => inbox.id === source.inboxId)?.name ?? "Inbox",
          },
          {
            key: "versions",
            icon: <Icon name="history" size={14} />,
            label: `${source.versions.length === 1 ? "1 version" : `${source.versions.length} versions`}`,
          },
          ...(source.page ? [{ key: "page", label: <FromApp app="library" href={source.page.url}>From a page in Documents</FromApp> }] : []),
        ]}
        actions={
          // A page's next version is the page read again, never a file put in its place.
          workspace.user.role === "admin" && !source.page &&
          versionId !== "new" && (
            <Button
              type="button"
              variant="primary"
              onClick={() =>
                router.push(`/knowledge?source=${id}&version=new`, { scroll: false })
              }
            >
              <Icon name="file-plus" />
              New version
            </Button>
          )
        }
      />
      {source.page?.state === "changed" && (
        <Alert
          tone="warning"
          action={workspace.user.role === "admin" ? <Button size="sm" loading={reading} loadingLabel="Reading the page…" onClick={readAgain}>Read it again</Button> : undefined}
        >
          The page has changed since its text was read. {source.publishedVersion ? "Replies still use the text before the change." : "This text is from before the change."}
        </Alert>
      )}
      {source.page?.state === "gone" && (
        <Alert tone="warning">
          Documents does not give this page out any more: it was deleted, or marked as one that stays inside the company. {source.publishedVersion ? "Replies still use its text until a manager withdraws it." : "Its text is still here."}
        </Alert>
      )}
      {versionId === "new" && workspace.user.role === "admin" && !source.page ? (
        <SourceEditor
          key="editor"
          workspace={workspace}
          source={source}
          initialVersion={source.versions[0]}
          saved={saved}
          reload={reload}
          cancel={() => router.push(`/knowledge?source=${id}`, { scroll: false })}
        />
      ) : (
        <>
          {(versions.length > 1 || !!before || !!error) && (
          <div className="knowledge-version-nav">
            {/* The strip had an aria-label and nothing a sighted reader could
                see: a row of dots that looked like decoration. */}
            <p className="fx-label">Versions</p>
            <VersionTimeline
              versions={versions}
              selected={selectedVersion}
              onSelect={(version) =>
                router.push(`/knowledge?source=${id}&version=${version}`, {
                  scroll: false,
                })
              }
              older={!!before}
              loadingOlder={loadingOlder}
              loadOlder={loadOlder}
            />
            {error && (
              <Alert tone="danger" size="sm" live="assertive">
                {error}
              </Alert>
            )}
          </div>
          )}
          {selectedVersion ? (
            <SourceVersion
              key={`${selectedVersion}:${chunk}`}
              chunk={chunk}
              source={source}
              versionId={selectedVersion}
              published={source.publishedVersion}
              workspace={workspace}
              refresh={refresh + localRefresh}
              updated={updated}
              reload={reload}
            />
          ) : (
            <p className="knowledge-message">No versions to display.</p>
          )}
        </>
      )}
    </>
  );
}
