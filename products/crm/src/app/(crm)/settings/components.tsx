import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { SERVER_SETUP_COPY } from "@codefox/shared/access";
import { buttonClass } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { Button, cx } from "@/components/ui";

/*
 * Settings in the redesign's idiom (FNC-239), the pieces every settings screen
 * draws the same way: the screen's heading, its cards (a `border-b` head with
 * the setting's name and one line saying what it does, then the controls), a
 * row inside a card, and the Save at a form's foot.
 */

/**
 * A settings screen's heading, beside the menu and under the Settings title:
 * its icon and name, one line of what it is for, and its own buttons.
 */
export function SettingsPageHeader({
  icon: Icon,
  title,
  description,
  badge,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  description: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    // One line, as the page heads are (Dorian): the screen's name, then
    // what it is for beside it, wrapping under it only when there is no room.
    <header className="mb-4 flex min-h-[var(--fx-control-h)] flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-x-3 gap-y-0.5">
        <div className="flex items-center gap-2">
          <Icon className="size-[18px] shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
          <h2 className="text-lg font-semibold tracking-tight text-balance">{title}</h2>
          {badge}
        </div>
        <p className="max-w-3xl text-xs text-muted-foreground">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/**
 * One card of a settings screen, built as a record page's card is: the head
 * (`border-b`, the name in `text-base`, one plain line of what the setting
 * does, and the card's own buttons), then the controls. `help` is the rest of
 * the story (the rules, the caveats), read above the controls in the muted
 * tone. `flush` drops the body's padding for a list or a table that runs edge
 * to edge, the table's own frame folded into the card's.
 */
export function SettingsSection({
  id,
  title,
  description,
  help,
  actions,
  children,
  className,
  flush,
}: {
  /** The anchor an index or a notice links to. */
  id?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  help?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section id={id} className={cx("fx-card overflow-hidden", id && "scroll-mt-6", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-3.5">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="text-base font-semibold text-balance">{title}</h3>
          {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div
        className={
          flush
            ? "[&_.fx-table-wrap]:rounded-none [&_.fx-table-wrap]:border-0 [&_.fx-table-wrap]:shadow-none"
            : "p-5"
        }
      >
        {help ? <p className={cx("max-w-3xl text-xs leading-relaxed text-muted-foreground", flush ? "px-5 pt-4" : "mb-4")}>{help}</p> : null}
        {children}
      </div>
    </section>
  );
}

/** A line of a card: an icon, what it is with its state, one line on it, and its control. */
export function SettingsRow({
  icon: Icon,
  title,
  description,
  status,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  description: React.ReactNode;
  status?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">{title}</h4>
            {status}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2 pl-11 sm:pl-0">{actions}</div> : null}
    </div>
  );
}

/**
 * A form's foot inside a card: what it does now (or why it does not) on the
 * left, and its Save on the right, spinning while it saves. Every settings
 * form ends in one, so Save is always in the same place.
 */
export function SaveRow({ note, label = "Save", className }: { note?: React.ReactNode; label?: string; className?: string }) {
  return (
    <div className={cx("flex flex-wrap items-center justify-end gap-x-4 gap-y-2", className)}>
      {note ? <div className="mr-auto min-w-0 flex-1 basis-64 space-y-1.5 text-xs leading-relaxed text-muted-foreground">{note}</div> : null}
      <Button type="submit" variant="primary" size="sm" loadingLabel="Saving…">
        {label}
      </Button>
    </div>
  );
}

/** The forms of one card, each its own save, ruled apart. */
export function SettingsForms({ children }: { children: React.ReactNode }) {
  return <div className="divide-y divide-border/60 [&>*]:py-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">{children}</div>;
}

/**
 * A settings screen's few numbers on one card, drawn as the record pages'
 * strip is: the accent rule on top, a label, the figure, and a link to the
 * rows it counts. A warning figure reads in the warning ink.
 */
export function SettingsMetrics({
  label,
  items,
}: {
  label: string;
  items: Array<{ key: string; label: string; value: React.ReactNode; href?: string; warn?: boolean; note?: string }>;
}) {
  return (
    <section
      aria-label={label}
      className="fx-card mb-6 grid grid-cols-2 overflow-hidden border-t-2 border-t-[var(--fx-accent)] sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none"
    >
      {items.map((item, i) => {
        const body = (
          <>
            <span className="block text-xs text-muted-foreground">{item.label}</span>
            <span className={cx("mt-1.5 block text-xl font-semibold tracking-tight tabular-nums", item.warn && "text-[var(--fx-warn)]")}>
              {item.value}
            </span>
            {item.note ? <span className="mt-1 block whitespace-normal text-xs text-muted-foreground">{item.note}</span> : null}
          </>
        );
        const box = cx(
          "min-w-0 border-border px-5 py-4",
          i > 0 && "sm:border-l",
          i % 2 === 1 && "max-sm:border-l",
          i >= 2 && "max-sm:border-t",
          item.href && "transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]",
        );
        return item.href ? (
          <Link key={item.key} href={item.href} className={box}>
            {body}
          </Link>
        ) : (
          <div key={item.key} className={box}>
            {body}
          </div>
        );
      })}
    </section>
  );
}

/**
 * Where the server's own facts are while Codefox Admin is connected:
 * sign-in, email, AI and the links between products are set up once for every
 * product and shown on Admin's Server page, so a screen here names them once, with the way there, instead of
 * restating each. The suite's words (`SERVER_SETUP_COPY`); `url` is `serverSetupUrl()`, which a Fennec running alone
 * answers null, and then nothing is drawn.
 */
export function ServerSetupPointer({ url, className }: { url: string; className?: string }) {
  return (
    <Alert
      tone="info"
      size="sm"
      className={className}
      title={SERVER_SETUP_COPY.title}
      action={<a className={buttonClass({ size: "sm" })} href={url} target="_blank" rel="noreferrer">{SERVER_SETUP_COPY.link}</a>}
    >
      {SERVER_SETUP_COPY.body}
    </Alert>
  );
}

/**
 * The gap between a settings page's cards: 24px, the suite's gap between page
 * sections, in one place rather than each screen's own `space-y`.
 */
export function SettingsStack({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cx("space-y-6", className)}>{children}</div>;
}
