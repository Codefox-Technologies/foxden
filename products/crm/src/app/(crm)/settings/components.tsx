import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { SERVER_SETUP_COPY } from "@codefox/shared/access";
import { buttonClass } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { Button, cx } from "@/components/ui";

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

export function SettingsForms({ children }: { children: React.ReactNode }) {
  return <div className="divide-y divide-border/60 [&>*]:py-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">{children}</div>;
}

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
 * `url` is `serverSetupUrl()`, null on a Fennec running alone, and then nothing is drawn. The words are
 * the suite's (`SERVER_SETUP_COPY`).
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

export function SettingsStack({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cx("space-y-6", className)}>{children}</div>;
}
