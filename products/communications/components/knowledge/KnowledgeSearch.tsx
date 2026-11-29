"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, FileText, Search, X } from "lucide-react";
import { api, errorMessage } from "@/lib/client/api";
import { plainText } from "@/lib/client/plain-text";
import { useDebounced } from "@/packages/brand/react/use-debounced";
import { rankFuzzy } from "@/packages/brand/react/fuzzy";
import type {
  KnowledgePassage,
  KnowledgeSourceSummary,
  StaffWorkspace,
} from "@/lib/client/types";
import { Highlight } from "@/packages/brand/react/Highlight";
import { SearchMenuFoot, useSearchMenu } from "../SearchMenu";
import { chipGlyph, chipTone, publicationState, versionTone } from "./SourceList";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";

type Option =
  | { kind: "source"; key: string; source: KnowledgeSourceSummary }
  | { kind: "passage"; key: string; passage: KnowledgePassage };

// ts_headline marks matched words between \u0002 and \u0003 (see
// searchKnowledgePassages); the text itself is never parsed as markup, and its
// Markdown marks are dropped (`plainText`) so a passage reads as words.
function Snippet({ text }: { text: string }) {
  const parts = plainText(text).split(/(\u0002[^\u0003]*\u0003)/);
  return (
    <>
      {parts.map((part, at) =>
        part.startsWith("\u0002") ? (
          <mark key={at}>{part.slice(1, -1)}</mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

function chipLabel(version: Parameters<typeof versionTone>[0]) {
  const tone = versionTone(version);
  return tone === "live" ? "Live" : tone === "scheduled" ? "Scheduled" : publicationState(version);
}

// What the matches mean for a visitor who asks the same thing: the assistant
// cites only live passages, so the verdict is the useful half of the search.
function verdict(passages: KnowledgePassage[]): { tone: string; text: string } {
  const live = passages.filter((passage) => passage.live).length;
  if (!passages.length)
    return {
      tone: "withdrawn",
      text: "No source text mentions this. A visitor asking it is handed to your team.",
    };
  if (!live)
    return {
      tone: "scheduled",
      text: "Only text that is not live matches: a draft, staff-only text, or a version waiting on its date. The assistant cannot answer this yet.",
    };
  return {
    tone: "live",
    text: `${live} live passage${live === 1 ? "" : "s"} the assistant can cite for this.`,
  };
}

/**
 * The register's search box. Titles filter the list as you type and fuzzy
 * match in the menu; the text of every published and draft version is
 * searched on the server the way the assistant retrieves, so a staff member
 * can type a visitor's question and see what it would be answered from.
 */
export function KnowledgeSearch({
  workspace,
  sources,
  search,
  setSearch,
}: {
  workspace: StaffWorkspace;
  sources: KnowledgeSourceSummary[];
  search: string;
  setSearch: (value: string) => void;
}) {
  const router = useRouter();
  const [result, setResult] = useState<{
    query: string;
    passages: KnowledgePassage[];
    corrections: { from: string; to: string }[];
  }>();
  const [error, setError] = useState("");
  const query = search.trim();
  const userId = workspace.user.id;

  const settledQuery = useDebounced(query, 180);
  useEffect(() => {
    if (!query || settledQuery !== query) return;
    let cancelled = false;
    api<{
      passages: KnowledgePassage[];
      corrections: { from: string; to: string }[];
    }>(
      `/knowledge/passages?query=${encodeURIComponent(query.slice(0, 200))}`,
      { headers: { "X-Communications-User": userId } },
    )
      .then((data) => {
        if (cancelled) return;
        setResult({ query, ...data });
        setError("");
      })
      .catch((error) => !cancelled && setError(errorMessage(error)));
    return () => {
      cancelled = true;
    };
  }, [query, settledQuery, userId]);

  const current = result?.query === query ? result : undefined;
  const passages = current?.passages;
  const inboxName = (id: string) =>
    workspace.inboxes.find((inbox) => inbox.id === id)?.name ?? "Inbox";

  const options = useMemo<Option[]>(() => {
    if (!query) return [];
    const titles = rankFuzzy(query, sources, (source) => [source.title])
      .slice(0, 4)
      .map<Option>((source) => ({ kind: "source", key: source.id, source }));
    const text = (passages ?? []).map<Option>((passage) => ({
      kind: "passage",
      key: passage.chunkId,
      passage,
    }));
    return [...titles, ...text];
  }, [query, sources, passages]);

  function open(option: Option | undefined) {
    if (!option) return;
    if (option.kind === "source")
      router.push(`/knowledge?source=${option.source.id}`, { scroll: false });
    else {
      const { sourceId, versionId, ordinal } = option.passage;
      router.push(
        `/knowledge?source=${sourceId}&version=${versionId}&chunk=${ordinal}`,
        { scroll: false },
      );
    }
  }

  const { box, listId, index, showing, inputProps, optionProps } = useSearchMenu({
    search,
    setSearch,
    count: options.length,
    visible: !!query,
    onChoose: (at) => open(options[at]),
  });

  const summary = passages ? verdict(passages) : null;
  const groups = [
    { kind: "source", label: "Sources" },
    { kind: "passage", label: "In the text" },
  ] as const;

  return (
    <div className="search-field knowledge-search fx-toolbar-grow" ref={box}>
      <Search size={16} aria-hidden="true" />
      <input
        className="fx-input"
        aria-label="Search sources and their text"
        placeholder="Search or ask a question"
        {...inputProps}
      />
      {search && (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear search"
          onClick={() => setSearch("")}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
      {showing && (
        <div className="search-menu knowledge-search-menu" id={listId} role="listbox" aria-label="Search results">
          {!!current?.corrections.length && (
            <p className="knowledge-corrected" aria-live="polite">
              Showing results for{" "}
              {current.corrections.map((c, at) => (
                <span key={c.from}>
                  {at > 0 && ", "}
                  <s>{c.from}</s> <strong>{c.to}</strong>
                </span>
              ))}
            </p>
          )}
          {groups.map(({ kind, label }) => {
            const members = options
              .map((option, at) => ({ option, at }))
              .filter(({ option }) => option.kind === kind);
            if (!members.length) return null;
            return (
              <div key={kind} role="group" aria-label={label}>
                <p className="search-group" aria-hidden="true">
                  {label}
                </p>
                {members.map(({ option, at }) => {
                  const version =
                    option.kind === "passage"
                      ? option.passage
                      : (option.source.publishedVersion ?? option.source.latestVersion);
                  return (
                    <div
                      key={option.key}
                      {...optionProps(at)}
                      className={`search-option ${option.kind === "passage" ? "knowledge-passage" : ""} ${at === index ? "is-active" : ""}`}
                    >
                      <span className="search-icon" aria-hidden="true">
                        {option.kind === "source" ? <BookOpen size={14} /> : <FileText size={14} />}
                      </span>
                      <span className="search-text">
                        {option.kind === "source" ? (
                          <>
                            <span className="search-label">
                              <Highlight text={option.source.title} query={query} />
                            </span>
                            <small>{inboxName(option.source.inboxId)}</small>
                          </>
                        ) : (
                          <>
                            <span className="search-label">
                              {option.passage.title}
                              <small>
                                {" "}
                                · Version {option.passage.versionNumber}
                                {option.passage.page !== null && ` · Page ${option.passage.page}`}
                              </small>
                            </span>
                            <span className="knowledge-snippet">
                              <Snippet text={option.passage.snippet} />
                            </span>
                          </>
                        )}
                      </span>
                      {version && (
                        <Chip size="sm" tone={chipTone(version)} icon={<Icon name={chipGlyph(version)} size={12} />}>
                          {chipLabel(version)}
                        </Chip>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          <p className="knowledge-verdict" data-tone={summary?.tone} role="status">
            {error
              ? error
              : summary
                ? summary.text
                : "Searching the text of every source…"}
          </p>
          <SearchMenuFoot />
        </div>
      )}
    </div>
  );
}
