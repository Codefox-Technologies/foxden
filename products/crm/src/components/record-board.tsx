"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Columns3 } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { Board, BoardCard, type BoardColumnData } from "@brand/react/Board";
import type { BoardRecord } from "@brand/react/board-state";
import { buttonClass } from "@brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { toast } from "@brand/react/Toaster";
import { Badge, cx } from "@/components/ui";
import type { RecordCardItem } from "@/components/record-cards";
import { useEarlierMoveQuestion } from "@/components/stage-move-checks";
import { moveBoardCardAction } from "@/app/(crm)/board-actions";
import { fillLeadFieldsAction } from "@/app/(crm)/leads/actions";
import { useRequiredFill } from "@/components/required-fill";
import type { BoardColumn, BoardField, BoardList } from "@/modules/boards/columns";
import type { LeadStage } from "@/modules/leads/stage-roles";
import { LeadStageHead } from "@/components/lead-stage-menu";
import { BoardEdit } from "@/components/board-edit";
import { totalText } from "@/components/column-totals";
import { BOARD_FIELDS_PARAM, parseBoardFields, pickFacts } from "@/modules/boards/card-fields";
import type { TotalResult } from "@/modules/totals/calc";
import own from "./record-board.module.css";

/** Cards a column shows at first, and grows by: the Opportunities board's step. */
const STEP = 12;
/** The records with no value are the column "", which is not an id a column may have. */
const idOf = (key: string) => key || "-";
const keyOf = (id: string) => (id === "-" ? "" : id);

interface RecordBoardCard extends RecordCardItem {
  /** The column it sits in: its value of the grouped field, or "" for none. */
  group: string;
}

/** A card as the brand board holds it: the board's own shape, with the list's card beside it for the face it draws. */
type Item = BoardRecord & { card: RecordBoardCard };

/**
 * A list as a board (Corwin): Leads, Contacts or Companies in a column
 * per value of one field, each column with its count. It is the suite's
 * `Board` (drag, a keyboard move, the Move menu on a touch screen, the narrow
 * column tabs), with what is Fennec's here: dropping a card on another column
 * sets the field through its record page's own action, after the earlier-stage
 * question or a required-field popup where the stage has one; a refusal puts
 * the card back and says why. The grouping is the URL's `group`, so a saved
 * view keeps it. The columns are sorted by the data, so a card cannot be put
 * elsewhere in its own column (`reorder` is off).
 */
export function RecordBoard({
  list,
  field,
  fields,
  columns,
  cards,
  cap,
  stages,
  totals,
}: {
  list: BoardList;
  field: BoardField;
  /** What the Group by menu offers. */
  fields: { key: string; label: string }[];
  columns: BoardColumn[];
  cards: RecordBoardCard[];
  /** How many cards each column loaded; Show more past them asks for more. */
  cap: number;
  /** The lead stages, on an admin's stage board: each column gets its stage's ⋯. */
  stages?: readonly LeadStage[];
  /**
   * The columns the board can add up (Corwin), and the one it adds up
   * under each column now, by the column's value (`boardTotals`).
   */
  totals?: { options: { key: string; label: string }[]; column?: string; label?: string; byColumn?: Record<string, TotalResult> };
}) {
  const search = useSearchParams();
  const path = usePathname();
  const [question, ask] = useEarlierMoveQuestion();
  const [fillDialog, askFill] = useRequiredFill("lead");
  const [pending, start] = useTransition();
  const [shown, setShown] = useState<Record<string, number>>({});
  // Where a dropped card sits until the page answers; the answer redraws the board.
  const [moved, setMoved] = useState<Record<string, string>>({});
  useEffect(() => setMoved({}), [cards]);

  const groupOf = (card: RecordBoardCard) => moved[card.id] ?? card.group;
  const counts = useMemo(() => {
    const out = Object.fromEntries(columns.map((c) => [c.key, c.count]));
    for (const card of cards) {
      const to = moved[card.id];
      if (to === undefined || to === card.group) continue;
      out[card.group] = (out[card.group] ?? 1) - 1;
      out[to] = (out[to] ?? 0) + 1;
    }
    return out;
  }, [columns, cards, moved]);
  // On the stage board only a lead still on the ladder moves; anything else moves from any column.
  const movable = (c: RecordBoardCard) => !field.ladder || field.ladder.includes(groupOf(c));
  const label = (key: string) => columns.find((c) => c.key === key)?.label ?? key;

  // A drop, or a pick from a card's Move menu where there is no drag (a touch screen).
  const moveTo = async (card: RecordBoardCard, to: string) => {
    if (groupOf(card) === to) return;
    const from = groupOf(card);
    let answer: boolean | null = null;
    if (field.ladder && field.ladder.indexOf(to) < field.ladder.indexOf(from)) {
      answer = await ask({ name: card.title, from: label(from), to: label(to) });
      if (answer === null) return;
    }
    send(card, to, answer);
  };
  // The move itself; also what a filled-in popup sends again.
  const send = (card: RecordBoardCard, to: string, answer: boolean | null) => {
    setMoved((prev) => ({ ...prev, [card.id]: to }));
    start(async () => {
      const result = await moveBoardCardAction(list, card.id, field.key, to, answer);
      if (result.error) {
        setMoved((prev) => {
          const next = { ...prev };
          delete next[card.id];
          return next;
        });
        // A lead stage that needs a blank required field (Corwin): fill it in, then the move again.
        if (result.missing?.length) {
          void askFill({
            sentence: result.error,
            missing: result.missing,
            href: `/leads/${card.id}`,
            save: (form) => fillLeadFieldsAction(card.id, form),
          }).then((filled) => filled && send(card, to, answer));
        } else toast(result.error, { tone: "danger" });
      }
    });
  };

  const here = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(search.toString());
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return `${path}?${next.toString()}`;
  };
  const groupHref = (key: string) => here({ group: key, cards: null });
  // What the cards show (Corwin): the fields picked in Edit, else the list's first four.
  const fieldsShown = parseBoardFields(search.get(BOARD_FIELDS_PARAM));
  const fieldOptions = [...new Map(cards.flatMap((c) => c.facts ?? []).flatMap((f) => (f.key ? [[f.key, { key: f.key, label: f.label }] as const] : []))).values()];
  // A column in the words its card uses, where a card shows it.
  const wordFor = (key: string, fallback: string) => fieldOptions.find((f) => f.key === key)?.label ?? fallback;
  const totalOptions = totals?.options.map((o) => ({ key: o.key, label: wordFor(o.key, o.label) }));
  const totalLabel = totals?.column && totals.label ? wordFor(totals.column, totals.label) : undefined;
  const moreHref = here({ cards: String(cap * 2) });

  const lanes: BoardColumnData<Item>[] = columns.map((col) => {
    const rows = cards.filter((c) => groupOf(c) === col.key);
    const visible = shown[col.key] ?? STEP;
    const count = counts[col.key] ?? 0;
    const title = (
      <>
        <span title={col.label} className={cx("min-w-0 truncate", col.key === "" && "text-muted-foreground")}>
          {/* The chip ellipsises its own word: an inline chip in a truncating span was cut mid-word ("Outreach attem") in a narrow column. */}
          {col.tone ? <Badge tone={col.tone} className="fx-chip-dot max-w-full"><span className="min-w-0 truncate">{col.label}</span></Badge> : col.label}
        </span>
      </>
    );
    const stage = stages?.find((s) => s.key === col.key);
    return {
      id: idOf(col.key),
      title: col.label,
      count,
      noDrop: !col.droppable,
      heading: stage ? <LeadStageHead stage={stage} stages={stages!}>{title}</LeadStageHead> : title,
      // The column's total (Corwin): over every card it holds, one line per currency.
      total: totalLabel ? (
        <span title={totalLabel} data-column-total="">
          {totals?.byColumn?.[col.key] ? totalText(totals.byColumn[col.key]!).join(" · ") : "—"} <span className="font-normal">{totalLabel.toLowerCase()}</span>
        </span>
      ) : undefined,
      items: rows.slice(0, visible).map((card) => ({ id: card.id, title: card.title, disabled: !movable(card), card })),
      footer:
        rows.length > visible ? (
          <button
            type="button"
            onClick={() => setShown((prev) => ({ ...prev, [col.key]: visible + STEP }))}
            className="fx-press rounded-lg py-1.5 text-xs font-medium text-muted-foreground hover:bg-card hover:text-accent-700"
          >
            Show {Math.min(STEP, rows.length - visible)} more
          </button>
        ) : count > rows.length ? (
          // Every card loaded is showing and the column holds more: load more per column.
          <Link
            href={moreHref}
            scroll={false}
            className="fx-press rounded-lg py-1.5 text-center text-xs font-medium text-muted-foreground hover:bg-card hover:text-accent-700"
          >
            Show more ({(count - rows.length).toLocaleString("en-GB")} not shown)
          </Link>
        ) : undefined,
    };
  });

  return (
    <div className={own.host}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Menu>
          <MenuTrigger className={buttonClass({ variant: "secondary", size: "sm" })} data-group-by="">
            <Columns3 className="size-4" aria-hidden />
            <span className="text-muted-foreground">Group by</span>
            <span className="max-w-48 truncate">{field.label}</span>
            <ChevronDown className="size-4" aria-hidden />
          </MenuTrigger>
          <MenuContent aria-label="Group by" className="w-64 max-w-[calc(100vw-2rem)]">
            {fields.map((f) => (
              <MenuItem key={f.key} asChild>
                <Link href={groupHref(f.key)} aria-current={f.key === field.key ? "true" : undefined}>
                  <Check className={cx("size-4", f.key !== field.key && "invisible")} aria-hidden />
                  <span className="truncate">{f.label}</span>
                </Link>
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
        {/* A finger cannot drag: there the card's own Move button says it. */}
        <span className="ml-auto text-xs text-muted-foreground max-sm:hidden pointer-coarse:hidden">
          Drag a card to another column to change its {field.label.toLowerCase()}.
        </span>
        <BoardEdit fields={fieldOptions} totals={totalOptions} />
      </div>

      <Board<Item>
        label={`${field.label} board`}
        columns={lanes}
        reorder={false}
        onMove={(_next, move) => {
          const card = cards.find((c) => c.id === move.cardId);
          if (card) void moveTo(card, keyOf(move.columnId));
        }}
        renderCard={({ card }) => <RecordCard card={card} fields={fieldsShown} />}
      />
      {pending
        ? createPortal(
            <div className="pointer-events-none fixed right-4 bottom-4 z-40 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg v9:bg-[var(--fx-ink)] v9:text-[var(--fx-surface)]">
              Saving…
            </div>,
            document.body,
          )
        : null}
      {question}
      {fillDialog}
    </div>
  );
}

/** A list's card in the board's shape: who, under them the line the list shows, its chips and its first facts. */
function RecordCard({ card, fields }: { card: RecordBoardCard; fields: string[] | null }) {
  // The picked fields, else the first four, so a column reads down; the rest are a click away on the record.
  const facts = pickFacts(card.facts ?? [], fields);
  return (
    <BoardCard href={card.href} title={card.title} lead={card.mark ?? <Avatar name={card.title} image={card.image} size="sm" />} meta={card.subtitle} chips={card.badges}>
      {facts.length > 0 ? (
        <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/70 pt-2 text-xs">
          {facts.map((f) => (
            <div key={f.key ?? f.label} className="min-w-0">
              <dt className="text-muted-foreground/70">{f.label}</dt>
              <dd className="truncate text-foreground/80">{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </BoardCard>
  );
}
