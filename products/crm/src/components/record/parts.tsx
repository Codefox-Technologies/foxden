import type { CSSProperties, ReactNode } from "react";
import { Mail, type LucideIcon } from "lucide-react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { CallButton } from "@/app/(crm)/contacts/call-button";
import { CopyButton } from "@brand/react/copy";
import { cx } from "@/components/ui";
import { FavouriteStar } from "@/components/favourites";
import type { CallableField } from "@/modules/calls/click-to-call";
import type { CallButtonMode } from "@/modules/calls/cape-dial";
import styles from "./record.module.css";

export function RecordHeader({
  kind,
  face,
  title,
  badges,
  subtitle,
  actions,
  facts,
  chips,
  journey,
  favourite,
}: {
  /** For the page's own checks: `data-record-header`. */
  kind: "lead" | "deal" | "contact" | "company" | "partner" | "partnerLead" | "task" | "prospect";
  face: ReactNode;
  /** The page's one h1, which the suite's assistant reads as its title. */
  title: string;
  badges?: ReactNode;
  subtitle: ReactNode;
  /** Optional for a record not made yet (New opportunity), which has neither. */
  actions?: ReactNode;
  facts?: ReactNode;
  chips?: ReactNode;
  journey?: { title: string; note: ReactNode; body: ReactNode };
  /** The record's id, for the star. */
  favourite?: string;
}) {
  return (
    <section className="fx-card overflow-hidden" data-record-header={kind}>
      <div className={styles.band} aria-hidden />
      <div className="px-5 pb-5 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 grow basis-80 flex-col lg:basis-[26rem] items-start gap-3 sm:flex-row sm:items-end sm:gap-4">
            {/*
             * On a tablet the name wraps to three or four lines, which would push a bottom-aligned face off the band:
             * there it keeps to the band.
             */}
            <div className={cx(styles.face, "sm:max-xl:self-start")}>{face}</div>
            <div className="min-w-0 pb-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="fx-page-title text-xl font-semibold tracking-tight text-balance">{title}</h1>
                {favourite ? <FavouriteStar recordId={favourite} name={title} /> : null}
                {badges}
              </div>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">{subtitle}</p>
            </div>
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
        {facts ? <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">{facts}</div> : null}
        {chips ? <div className="mt-4 flex flex-wrap items-center gap-2">{chips}</div> : null}
      </div>
      {journey ? (
        <div className="border-t border-border bg-[var(--fx-surface)] px-5 py-5 sm:px-6">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="text-sm font-semibold">{journey.title}</h2>
            <span className="text-xs text-muted-foreground">{journey.note}</span>
          </div>
          {journey.body}
        </div>
      ) : null}
    </section>
  );
}

interface ContactNumber {
  field: CallableField;
  icon: LucideIcon;
  label: string;
  value: string | null;
  /** Normalised for calling; null when it cannot be dialled or the person is Do Not Call. */
  e164: string | null;
}

export function ContactChips({
  contactId,
  email,
  numbers,
  linkedin,
  callMode,
  capeOrigin = null,
}: {
  /** The person a number rings; without one (a company's switchboard) there is no call button. */
  contactId?: string;
  email: string | null;
  numbers: ContactNumber[];
  linkedin: { href: string; label: string } | null;
  callMode: CallButtonMode;
  /** Where `cape` mode hands the number to; unused by the CloudTalk modes. */
  capeOrigin?: string | null;
}) {
  return (
    <>
      {email ? (
        <span className={styles.chip}>
          <Mail size={14} aria-hidden />
          <a href={`mailto:${email}`}>{email}</a>
          <CopyButton value={email} label="Copy email" />
        </span>
      ) : null}
      {numbers.map(({ field, icon: Icon, label, value, e164 }) =>
        value ? (
          <span className={styles.chip} key={field}>
            <Icon size={14} aria-hidden />
            <span className={styles.chipLabel}>{label}</span>
            <span className="tabular-nums">{value}</span>
            <CopyButton value={value} label={`Copy ${label}`} />
            {contactId && e164 ? <CallButton contactId={contactId} field={field} e164={e164} mode={callMode} capeOrigin={capeOrigin} /> : null}
          </span>
        ) : null,
      )}
      {linkedin ? (
        <a className={styles.chip} href={linkedin.href} target="_blank" rel="noreferrer">
          <span aria-hidden className="text-[11px] font-bold text-[var(--fx-accent-ink)]">in</span>
          <span className="pr-1.5">{linkedin.label}</span>
        </a>
      ) : null}
    </>
  );
}

export interface Metric {
  key: string;
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  hint: ReactNode | null;
  href?: string;
  warn?: boolean;
  /** A word, not a number: it reads at a smaller size. */
  text?: boolean;
  on?: boolean;
}

export function MetricStrip({ label, metrics }: { label: string; metrics: Metric[] }) {
  return (
    <div className="@container">
      <section aria-label={label} className={stripClass(metrics.length)}>
        {metrics.map((m, i) => {
          const box = cx(
            tileClass(i, metrics.length),
            m.href && "transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]",
            m.on && "bg-[var(--fx-accent-soft)]",
          );
          const body = (
            <>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <m.icon size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                {m.label}
              </div>
              <div className={cx("mt-2.5 font-semibold tracking-tight tabular-nums", m.text ? "text-base" : "truncate text-xl", m.warn && "text-danger-700")}>
                {m.value}
              </div>
              {m.hint ? (
                <p className={cx("mt-1 truncate text-xs", m.warn ? "font-medium text-danger-700" : "text-muted-foreground")}>{m.hint}</p>
              ) : null}
            </>
          );
          return m.href ? (
            <a key={m.key} href={m.href} data-metric={m.key} aria-current={m.on ? "true" : undefined} className={box}>
              {body}
            </a>
          ) : (
            <div key={m.key} data-metric={m.key} className={box}>
              {body}
            </div>
          );
        })}
      </section>
    </div>
  );
}

/**
 * Shared with its skeleton so the two cannot drift. A container query, not the window's width: beside the
 * rail a 1024px window leaves the page 730px. Five tiles need about 900px, four about 670px.
 */
const stripClass = (count: number) =>
  cx("fx-card grid grid-cols-2 overflow-hidden border-t-2 border-t-[var(--fx-accent)]", count === 5 ? "@4xl:grid-cols-5" : "@2xl:grid-cols-4");
function tileClass(i: number, count: number) {
  const odd = count % 2 === 1;
  const five = count === 5;
  return cx(
    "min-w-0 border-b border-border p-4 sm:p-5",
    five ? "@4xl:border-b-0 @4xl:border-r @4xl:last:border-r-0" : "@2xl:border-b-0 @2xl:border-r @2xl:last:border-r-0",
    i % 2 === 0 && "border-r",
    odd && i === count - 1 && cx("col-span-2 border-r-0", five ? "@4xl:col-span-1" : "@2xl:col-span-1"),
    i >= count - (odd ? 1 : 2) && "border-b-0",
  );
}

export function RecordColumns({ work, facts, history }: { work: ReactNode; facts: ReactNode; history: ReactNode }) {
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] xl:grid-rows-[auto_1fr]">
      <div className="min-w-0 space-y-6 xl:col-start-1 xl:row-start-1">{work}</div>
      <aside className="min-w-0 space-y-4 xl:col-start-2 xl:row-span-2 xl:row-start-1">{facts}</aside>
      <div className="min-w-0 xl:col-start-1 xl:row-start-2 xl:flex xl:flex-col xl:[&>:last-child]:flex-auto">{history}</div>
    </div>
  );
}

export function CardHead({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-5 py-3.5">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

export function RecordCard({
  title,
  head,
  id,
  children,
}: {
  title: string;
  head?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={cx("fx-card overflow-hidden", id && "scroll-mt-6")}>
      <CardHead title={title}>{head}</CardHead>
      {children}
    </section>
  );
}

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-border/60 px-5 py-1.5">{children}</dl>;
}

export function Fact({ label, menu, children }: { label: string; menu?: ReactNode; children: ReactNode }) {
  return (
    <div className={menu ? "group/field relative flex items-baseline justify-between gap-4 py-2.5" : "flex items-baseline justify-between gap-4 py-2.5"} {...(menu ? { "data-field-line": "" } : {})}>
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-sm font-medium break-words">{children}</dd>
      {menu}
    </div>
  );
}

export function Unset({ children }: { children: ReactNode }) {
  return <span className="font-normal text-muted-foreground">{children}</span>;
}

export function RecordLoading({
  columns,
  back = 40,
  face = "round",
  actions = [76, 86, 120, 54, 46],
  subtitle = [220],
  facts = 28,
  factWidths = [100, 60, 94],
  chips = [],
  journey = false,
  nameLines = 1,
  badge,
  tiles = 5,
  hints,
  wrapLabels = [],
  work = [3, 4],
  side = [4, 3],
}: {
  back?: number;
  face?: "round" | "square";
  actions?: number[];
  subtitle?: number[];
  /** 28px with an owner picker on the facts line, 20px without, 0 for none. */
  facts?: 0 | 20 | 28;
  factWidths?: number[];
  chips?: number[];
  journey?: boolean | JourneyShape;
  nameLines?: 1 | 2;
  badge?: number;
  tiles?: 4 | 5;
  /**
   * Which tiles carry a line under the figure. On a phone the tiles pair into rows, and a row of two without
   * one is 24px shorter. All by default.
   */
  hints?: boolean[];
  wrapLabels?: number[];
  work?: number[];
  side?: number[];
  columns?: ReactNode;
}) {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-6">
        <div className="flex h-5 items-center gap-1.5">
          <Skeleton width={14} height={14} />
          <Skeleton width={back} height={12} />
        </div>
        <section className="fx-card overflow-hidden">
          <div className={styles.band} />
          <div className="px-5 pb-5 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
              <div className="flex min-w-0 grow basis-80 flex-col items-start gap-3 sm:flex-row sm:items-end sm:gap-4">
                <div className={cx(styles.face, "sm:max-xl:self-start")}>
                  <Skeleton width={72} height={72} pill={face === "round"} style={{ borderRadius: face === "square" ? 16 : undefined }} />
                </div>
                <div className="min-w-0 pb-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className={nameLines > 1 ? "max-sm:w-full" : undefined}>
                      <div className="flex h-[30px] items-center">
                        <Skeleton width={280} height={22} style={{ maxWidth: "100%" }} />
                      </div>
                      {nameLines > 1 ? (
                        <div className="flex h-[30px] items-center sm:hidden">
                          <Skeleton width="55%" height={22} />
                        </div>
                      ) : null}
                    </div>
                    {badge ? <Skeleton width={badge} height={22} pill /> : null}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    {subtitle.map((width, i) => (
                      <div key={i} className="flex h-6 max-w-full items-center">
                        <Skeleton width={width} height={14} style={{ maxWidth: "100%" }} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {actions.length ? (
                <div className="flex flex-wrap items-center gap-2">
                  {actions.map((width, i) => (
                    <Skeleton key={i} width={width} height="var(--fx-control-h)" />
                  ))}
                </div>
              ) : null}
            </div>
            {facts ? (
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                {factWidths.map((width, i) => (
                  <div key={i} className="flex items-center" style={{ height: i === 0 ? facts : 20 }}>
                    <Skeleton width={width} height={12} />
                  </div>
                ))}
              </div>
            ) : null}
            {chips.length ? (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {chips.map((width, i) => (
                  <Skeleton key={i} width={width} height={32} pill style={{ maxWidth: "100%" }} />
                ))}
              </div>
            ) : null}
          </div>
          {journey ? (
            <div className="border-t border-border bg-[var(--fx-surface)] px-5 py-5 sm:px-6">
              <div className="mb-4 flex h-6 items-center justify-between gap-4">
                <Skeleton width={56} height={14} />
                <Skeleton width={240} height={12} style={{ maxWidth: "50%" }} />
              </div>
              <JourneySkeleton {...(journey === true ? JOURNEY : journey)} />
            </div>
          ) : null}
        </section>
        <div className="@container">
          <section className={stripClass(tiles)}>
            {Array.from({ length: tiles }, (_, i) => (
              <div key={i} className={tileClass(i, tiles)}>
                <div className="flex h-5 items-center">
                  <Skeleton width={96} height={12} />
                </div>
                {wrapLabels.includes(i) ? (
                  <div className="flex h-5 items-center sm:hidden">
                    <Skeleton width={64} height={12} />
                  </div>
                ) : null}
                <div className="mt-2.5 flex h-[30px] items-center">
                  <Skeleton width={64} height={22} />
                </div>
                {hints?.[i] === false ? null : (
                  <div className="mt-1 flex h-5 items-center">
                    <Skeleton width={120} height={12} />
                  </div>
                )}
              </div>
            ))}
          </section>
        </div>
        {columns ?? (
          <RecordColumns
            work={work.map((lines, i) => (
              <CardSkeleton key={i} lines={lines} action={i === 0} />
            ))}
            facts={side.map((rows, i) => (
              <CardSkeleton key={i} lines={rows} facts />
            ))}
            history={<CardSkeleton lines={4} />}
          />
        )}
      </div>
    </Loading>
  );
}

interface JourneyShape {
  steps: number;
  metas: number;
  primary: boolean;
}

const JOURNEY: JourneyShape = { steps: 6, metas: 1, primary: true };

function JourneySkeleton({ steps, metas, primary }: JourneyShape) {
  return (
    <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
      <ol className={cx(styles.steps, "xl:flex-1")} style={{ "--steps": steps } as CSSProperties}>
        {Array.from({ length: steps }, (_, i) => (
          <li key={i} className={styles.step}>
            <div className={styles.stepHead}>
              <Skeleton width={32} height={32} pill style={{ flex: "none" }} />
              <span className={styles.stepLabel}>
                <Skeleton width={[64, 120, 80, 112, 128, 96][i % 6]} height={12} style={ON_LINE} />
              </span>
            </div>
            {i < metas ? (
              <div className={styles.stepMeta}>
                <Skeleton width={96} height={10} style={ON_LINE} />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2 xl:min-w-56 xl:flex-col xl:items-stretch">
        {primary ? <Skeleton width={210} height="var(--fx-control-h)" /> : null}
        <div className="flex flex-wrap gap-2 xl:[&>*]:flex-1">
          <Skeleton width={128} height="var(--fx-control-h-sm)" />
          {primary ? <Skeleton width={88} height="var(--fx-control-h-sm)" /> : null}
        </div>
      </div>
    </div>
  );
}

/** A bar sitting on a line of text, so the line (not the bar) sets the height. */
const ON_LINE = { display: "inline-block", verticalAlign: "middle", maxWidth: "100%" } as const;

export function CardSkeleton({ lines, facts = false, action = false, height }: { lines: number; facts?: boolean; action?: boolean; height?: number }) {
  return (
    <div className="fx-card overflow-hidden" style={{ height }}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="flex h-7 items-center">
          <Skeleton width={140} height={16} />
        </div>
        {action ? <Skeleton width={110} height="var(--fx-control-h-sm)" /> : null}
      </div>
      {facts ? (
        <div className="divide-y divide-border/60 px-5 py-1.5">
          {Array.from({ length: lines }, (_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 py-2.5 *:my-[3px]">
              <Skeleton width={72} height={12} />
              <Skeleton width={[96, 120, 80][i % 3]} height={14} />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3 p-5">
          {Array.from({ length: lines }, (_, i) => (
            <Skeleton key={i} height={14} width={i === lines - 1 && lines > 1 ? "60%" : "100%"} />
          ))}
        </div>
      )}
    </div>
  );
}
