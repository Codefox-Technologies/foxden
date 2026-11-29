"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, CalendarDays, ChevronRight, Ellipsis, Hourglass } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { Dialog } from "@brand/react/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toast, toastError } from "@brand/react/Toaster";
import { Badge, Table, Td, Th, cx, formatDateTime, leadStatusTone } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { ModalContent } from "@/components/modal";
import { TestBadge } from "@/components/test-record";
import { useEarlierMoveQuestion } from "@/components/stage-move-checks";
import { convertHref, type DiscoveryDrop, type DiscoveryStage } from "@/modules/leads/discovery";
import type { LeadStage } from "@/modules/leads/stage-roles";
import { advanceLeadStatusAction } from "../leads/actions";
import { DisqualifyLeadForm } from "../leads/[id]/disqualify-form";
import { DiscoverySatDialog } from "../leads/[id]/stage-journey";
import { day, OwnerFace } from "./deal-bits";
import styles from "./opportunities.module.css";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/** A lead at a stage worked on the board (Discovery booked or sat, as shipped), as the board, the table and the cards receive it. */
export interface SerializedDiscoveryLead {
  id: string;
  status: DiscoveryStage;
  contactName: string;
  contactPhoto: string | null;
  companyName: string | null;
  companyLogo: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerPhoto: string | null;
  /** Whole days in its stage, counted on the server (see the board's `stageAgeDays`). */
  stageAgeDays: number;
  /** Booked: the next meeting still to come. Sat: the meeting it sat. An instant. */
  meetingAt: string | null;
  /** Booked: a meeting whose time has passed with no outcome recorded. An instant. */
  awaitingOutcomeAt: string | null;
  /** The day "When did the discovery happen?" offers first (YYYY-MM-DD). */
  defaultDay: string;
  testRecord: boolean;
}

/** Everything the discovery columns need besides the leads. */
export interface DiscoveryInfo {
  leads: SerializedDiscoveryLead[];
  /** Each stage worked on the board (PROC-14), in the strip's order, by this instance's name for it. */
  labels: Record<DiscoveryStage, string>;
  /** Every lead stage, for an admin: each lead column's ⋯ is the stage's own menu. */
  stages?: LeadStage[];
  /** The stages a lead converts from (PROC-02), and the word for the one a drop asks for first. */
  convertsAt: string[];
  convertLabel: string;
  /** The disqualify reasons, translated. */
  reasons: Array<{ value: string; label: string }>;
}

type DiscoveryAct = Exclude<DiscoveryDrop, null> | "disqualify";
/** Runs an act on a lead; `to` names the column a `move` goes to. */
type DiscoveryActOn = (lead: SerializedDiscoveryLead, act: DiscoveryAct, to?: DiscoveryStage) => void;

/** Who the questions name: the company, else the person, as the lead page does. */
const subject = (lead: SerializedDiscoveryLead) => lead.companyName || lead.contactName;

/**
 * The lead's own moves, run from the board: Discovery sat asks the day it
 * happened, a move back asks whether the earlier move was a mistake, Qualify
 * opens the lead page's convert dialog, Disqualify its form. Each is the
 * action the lead page runs, so the rules, the audit and the meeting handling
 * are the same.
 */
export function useDiscoveryActs(info: DiscoveryInfo | null, today: string): [ReactNode, DiscoveryActOn, boolean] {
  const t = useTranslations("deals.list.discovery");
  const tj = useTranslations("leads.detail.journey");
  const router = useRouter();
  const [question, ask] = useEarlierMoveQuestion();
  const [pending, start] = useTransition();
  const [sat, setSat] = useState<SerializedDiscoveryLead | null>(null);
  const [satDay, setSatDay] = useState(today);
  const [dropping, setDropping] = useState<SerializedDiscoveryLead | null>(null);
  const labels = info?.labels;

  const act = (lead: SerializedDiscoveryLead, what: DiscoveryAct, to?: DiscoveryStage) => {
    if (!labels) return;
    if (what === "convert") return router.push(convertHref(lead.id));
    if (what === "satFirst") return void toast(t("satFirst", { stage: info.convertLabel }), { tone: "danger" });
    if (what === "disqualify") return setDropping(lead);
    if (what === "sat") {
      setSatDay(lead.defaultDay);
      return setSat(lead);
    }
    // "move": onto another lead column, booked unless named. A step back asks
    // whether the earlier move was a mistake; a step on is the lead's own move.
    const target = to ?? STAGE_KEY.meeting_booked;
    const order = Object.keys(labels);
    const back = order.indexOf(target) < order.indexOf(lead.status);
    const asked = back ? ask({ name: subject(lead), from: labels[lead.status] ?? lead.status, to: labels[target] ?? target }) : Promise.resolve(null);
    void asked.then((answer) => {
      if (back && answer === null) return;
      start(async () => {
        const form = new FormData();
        form.set("leadId", lead.id);
        form.set("to", target);
        if (answer !== null) form.set("earlierMoveWasMistake", String(answer));
        try {
          // A required field the stage needs (Corwin) comes back as its sentence.
          const refused = await advanceLeadStatusAction(form);
          if (refused.error) toast(refused.error, { tone: "danger" });
        } catch (error) {
          toastError(tj("moveFailed"), error);
        }
      });
    });
  };

  const dialogs = (
    <>
      {question}
      <DiscoverySatDialog
        open={sat !== null}
        onClose={() => setSat(null)}
        leadId={sat?.id ?? ""}
        name={sat ? subject(sat) : ""}
        to={labels?.[STAGE_KEY.meeting_held] ?? ""}
        today={today}
        day={satDay}
        onDayChange={setSatDay}
      />
      <Dialog open={dropping !== null} onClose={() => setDropping(null)}>
        <ModalContent size="md" title={tj("disqualify")} description={tj("disqualifyHint")}>
          {dropping && info ? (
            <DisqualifyLeadForm
              key={dropping.id}
              leadId={dropping.id}
              reasons={info.reasons}
              askDiscovery={dropping.status === STAGE_KEY.meeting_booked}
              today={today}
              defaultDay={dropping.defaultDay}
            />
          ) : null}
        </ModalContent>
      </Dialog>
    </>
  );
  return [dialogs, act, pending];
}

/** The meeting a card is about: the next one while booked, the one it sat once sat. */
function MeetingMark({ lead, today }: { lead: SerializedDiscoveryLead; today: string }) {
  const t = useTranslations("deals.list.discovery");
  if (lead.status === STAGE_KEY.meeting_booked && lead.awaitingOutcomeAt && !lead.meetingAt) {
    return (
      <span className={cx(styles.mark, styles.warn)} title={formatDateTime(lead.awaitingOutcomeAt)}>
        <CalendarDays size={12} aria-hidden />
        {t("awaiting", { date: day(lead.awaitingOutcomeAt, today) })}
      </span>
    );
  }
  if (!lead.meetingAt) {
    return (
      <span className={cx(styles.mark, styles.faint)}>
        <CalendarDays size={12} aria-hidden />
        {t("noMeeting")}
      </span>
    );
  }
  return (
    <span className={cx(styles.mark, lead.status === STAGE_KEY.meeting_booked && styles.accent)} title={formatDateTime(lead.meetingAt)}>
      <CalendarDays size={12} aria-hidden />
      {t(lead.status === STAGE_KEY.meeting_booked ? "meets" : "sat", { date: day(lead.meetingAt, today) })}
    </span>
  );
}

function StageDays({ lead }: { lead: SerializedDiscoveryLead }) {
  const t = useTranslations("deals");
  return (
    <span className={styles.mark} title={t("daysInStage", { count: lead.stageAgeDays })}>
      <Hourglass size={12} aria-hidden />
      {t("daysInStage", { count: lead.stageAgeDays })}
    </span>
  );
}

/** The card's own menu: the other board stages, Qualify where it converts, Disqualify, and the Meetings box (outcome, Nurture). */
function DiscoveryMenu({ lead, labels, convertsAt, onAct, className }: { lead: SerializedDiscoveryLead; labels: Record<DiscoveryStage, string>; convertsAt: readonly string[]; onAct: DiscoveryActOn; className?: string }) {
  const t = useTranslations("deals.list.discovery");
  const order = Object.keys(labels);
  const at = order.indexOf(lead.status);
  return (
    <Menu>
      <MenuTrigger className={cx(styles.moveButton, className)} aria-label={t("actions", { name: subject(lead) })} title={t("actionsShort")}>
        <Ellipsis size={14} aria-hidden />
      </MenuTrigger>
      <MenuContent align="end" aria-label={t("actionsShort")}>
        {convertsAt.includes(lead.status) ? <MenuItem onSelect={() => onAct(lead, "convert")}>{t("qualify")}</MenuItem> : null}
        {order.map((key, i) =>
          key === lead.status ? null : (
            <MenuItem key={key} onSelect={() => onAct(lead, key === STAGE_KEY.meeting_held ? "sat" : "move", key)}>
              {t(i < at ? "backTo" : "moveTo", { stage: labels[key]! })}
            </MenuItem>
          ),
        )}
        <MenuItem asChild>
          <Link href={`/leads/${lead.id}#meetings`}>{t("outcome")}</Link>
        </MenuItem>
        <div role="separator" className="fx-menu-sep" />
        <MenuItem tone="danger" onSelect={() => onAct(lead, "disqualify")}>{t("disqualify")}</MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** One lead on the board, in the opportunity card's grammar but with no money: it is not an opportunity yet. */
export function DiscoveryCard({
  lead,
  labels,
  convertsAt = [STAGE_KEY.meeting_held],
  today,
  onAct,
  isDragging,
  onDragStart,
  onDragEnd,
}: {
  lead: SerializedDiscoveryLead;
  labels: Record<DiscoveryStage, string>;
  /** The stages a lead converts from (PROC-02): Qualify shows at them. */
  convertsAt?: readonly string[];
  today: string;
  onAct: DiscoveryActOn;
  isDragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const t = useTranslations("deals.list.discovery");
  return (
    <article
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      data-discovery-card
      className={cx(
        "fx-card row-host board-card group relative cursor-grab p-3 active:cursor-grabbing motion-safe:hover:-translate-y-0.5 hover:border-primary/15 hover:shadow-md",
        isDragging && "dragging",
      )}
    >
      <div className="flex items-start gap-2.5">
        <CompanyMark name={lead.companyName ?? lead.contactName} image={lead.companyLogo} size="sm" />
        <div className="min-w-0 flex-1">
          <Link
            href={`/leads/${lead.id}`}
            draggable={false}
            title={lead.companyName ?? lead.contactName}
            className="row-link line-clamp-2 text-sm leading-snug font-semibold break-words text-foreground group-hover:text-accent-700"
          >
            {lead.companyName ?? lead.contactName}
          </Link>
          <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{t("lead")}</p>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <MeetingMark lead={lead} today={today} />
        <StageDays lead={lead} />
        {lead.testRecord ? <TestBadge /> : null}
      </div>
      {convertsAt.includes(lead.status) ? (
        <button type="button" className={buttonClass({ variant: "primary", size: "xs", className: "mt-2.5" })} onClick={() => onAct(lead, "convert")}>
          {t("qualify")}
          <ArrowRight className="size-3.5" aria-hidden />
        </button>
      ) : null}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/70 pt-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Avatar name={lead.contactName} image={lead.contactPhoto} size="xs" />
          <span className="truncate">{lead.contactName}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <DiscoveryMenu lead={lead} labels={labels} convertsAt={convertsAt} onAct={onAct} />
          <OwnerFace deal={lead} />
        </span>
      </div>
    </article>
  );
}

/**
 * The discovery leads over the table and the cards: their own group, never
 * rows among the opportunities, so the counts and values below stay
 * opportunities only. Folded to one line until opened, so the list it sits
 * over still starts on the first screen.
 */
export function DiscoveryGroup({ info, today, onAct }: { info: DiscoveryInfo; today: string; onAct: DiscoveryActOn }) {
  const t = useTranslations("deals.list.discovery");
  const td = useTranslations("deals");
  if (info.leads.length === 0) return null;
  const count = (stage: DiscoveryStage) => info.leads.filter((l) => l.status === stage).length;
  return (
    <details className="group/discovery mb-4" data-discovery-group>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg py-1.5 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2 text-sm font-semibold">
          <ChevronRight size={16} aria-hidden className="text-muted-foreground transition-transform group-open/discovery:rotate-90" />
          {t("groupTitle")}
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            {Object.keys(info.labels).map((s) => `${count(s)} ${info.labels[s]}`).join(" · ")}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">{t("groupHint")}</span>
      </summary>
      <div className="mt-2">
        <Table className="table-fixed">
          <thead>
            <tr>
              <Th className="w-[34%]">{t("lead")}</Th>
              <Th className="w-[20%]">{td("table.stage")}</Th>
              <Th className="w-[18%]">{t("meeting")}</Th>
              <Th className="w-[14%]">{td("table.owner")}</Th>
              <Th className="w-[14%]">
                <span className="sr-only">{t("actionsShort")}</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {info.leads.map((lead) => (
              <tr key={lead.id}>
                <Td>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <CompanyMark name={lead.companyName ?? lead.contactName} image={lead.companyLogo} size="sm" />
                    <Link href={`/leads/${lead.id}`} className="row-link min-w-0 truncate font-semibold hover:text-accent-700">
                      {lead.companyName ?? lead.contactName}
                    </Link>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">{lead.companyName ? lead.contactName : null}</span>
                    {lead.testRecord ? <TestBadge /> : null}
                  </span>
                </Td>
                <Td>
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge tone={leadStatusTone(lead.status)} className="fx-chip-dot">
                      {info.labels[lead.status]}
                    </Badge>
                    <span className="text-xs text-muted-foreground tabular-nums">{td("daysInStage", { count: lead.stageAgeDays })}</span>
                  </span>
                </Td>
                <Td>
                  <MeetingMark lead={lead} today={today} />
                </Td>
                <Td>
                  <span className="flex min-w-0 items-center gap-2">
                    <OwnerFace deal={lead} />
                    <span className={cx("truncate", !lead.ownerName && "text-muted-foreground")}>{lead.ownerName ?? td("list.card.noOwner")}</span>
                  </span>
                </Td>
                <Td className="text-right">
                  <span className="inline-flex items-center gap-1">
                    {info.convertsAt.includes(lead.status) ? (
                      <button type="button" className={buttonClass({ variant: "primary", size: "xs" })} onClick={() => onAct(lead, "convert")}>
                        {t("qualify")}
                      </button>
                    ) : null}
                    <DiscoveryMenu lead={lead} labels={info.labels} convertsAt={info.convertsAt} onAct={onAct} className={styles.moveVisible} />
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </details>
  );
}
