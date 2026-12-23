"use client";

import { Input, Select } from "@/packages/brand/react/controls";
import { SettingsGroup, SuiteManagedRow } from "@/packages/brand/react/Frame";
import { useWorkspaceChange } from "@/components/shell/workspace-change";
import { WEEKDAYS, WEEKDAY_NAMES, type WeekStart } from "@/lib/core/workspace/clock";
import type { WorkspacePage } from "@/lib/ui/workspace-config";

function Row({ id, title, hint, children }: { id: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <li className="sx-row sx-ws-row">
      <span className="sx-row-main">
        <span className="sx-row-title" id={`${id}-l`}>{title}</span>
        <span className="sx-row-meta" id={`${id}-h`}>{hint}</span>
      </span>
      <span className="sx-row-side sx-ws-control">{children}</span>
    </li>
  );
}

function Pane({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="sx-pane" aria-labelledby={id}>
      <header className="sx-pane-head"><h2 id={id} className="sx-pane-title">{title}</h2></header>
      <ul className="sx-rows">{children}</ul>
    </section>
  );
}

export function WorkspaceSettingsForm({ data, nameInAdmin = null, timezones, currencies }: {
  data: WorkspacePage; timezones: string[]; currencies: Array<{ code: string; name: string }>;
  /** The company's name as Foxden Admin holds it, and Admin's page for someone who can open it; null while this install keeps its own name. */
  nameInAdmin?: { name: string; href: string | null } | null;
}) {
  const change = useWorkspaceChange();
  const s = data.settings;
  const off = !data.canPropose;
  const set = (prop: string, value: unknown, summary: string) => change([{ op: "update_workspace", set: { [prop]: value } }], summary);

  // A typed value saves when it is left; one that can't be saved goes back to what is saved.
  const saveName = (el: HTMLInputElement) => {
    const n = el.value.trim();
    if (!n) { el.value = s.name; return; }
    if (n !== s.name) void set("name", n, `Renamed the workspace to ${n}`);
  };
  const saveDays = (el: HTMLInputElement) => {
    const n = Number(el.value);
    if (!Number.isInteger(n) || n < 1 || n > 366) { el.value = String(s.linkExpiryDays); return; }
    if (n !== s.linkExpiryDays) void set("linkExpiryDays", n, `New public links work for ${n} day${n === 1 ? "" : "s"}`);
  };
  const onEnter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.currentTarget.blur(); };

  return (
    <div className="sx-ws-panes">
      {nameInAdmin ? (
        <SettingsGroup title="General">
          <SuiteManagedRow label="Name" value={nameInAdmin.name} href={nameInAdmin.href} />
        </SettingsGroup>
      ) : (
        <Pane id="ws-general" title="General">
          <Row id="ws-name" title="Name" hint="Shown in emails and on the client portal.">
            <Input key={s.name} aria-labelledby="ws-name-l" aria-describedby="ws-name-h" defaultValue={s.name} maxLength={200} disabled={off}
              onBlur={(e) => saveName(e.currentTarget)} onKeyDown={onEnter} />
          </Row>
        </Pane>
      )}

      <Pane id="ws-clock" title="Clock">
        <Row id="ws-tz" title="Timezone" hint="What today, due dates, reminders, digests and schedules are read in, for everyone.">
          <Select aria-labelledby="ws-tz-l" aria-describedby="ws-tz-h" value={s.timezone} disabled={off}
            onChange={(e) => e.target.value !== s.timezone && void set("timezone", e.target.value, `The workspace keeps time in ${e.target.value}`)}>
            {timezones.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>)}
          </Select>
        </Row>
        <Row id="ws-week" title="Week starts on" hint="Calendars, date pickers, My time and dispatch weeks, and the weekly digest.">
          <Select aria-labelledby="ws-week-l" aria-describedby="ws-week-h" value={s.weekStart} disabled={off} search={false}
            onChange={(e) => e.target.value !== s.weekStart && void set("weekStart", e.target.value, `Weeks start on ${WEEKDAY_NAMES[e.target.value as WeekStart]}`)}>
            {WEEKDAYS.map((d) => <option key={d} value={d}>{WEEKDAY_NAMES[d]}</option>)}
          </Select>
        </Row>
      </Pane>

      <Pane id="ws-money" title="Money">
        <Row id="ws-cur" title="Default currency" hint="What a new money column, and a template's money columns, count in. Columns you already have keep theirs.">
          <Select aria-labelledby="ws-cur-l" aria-describedby="ws-cur-h" value={s.currency} disabled={off}
            onChange={(e) => e.target.value !== s.currency && void set("currency", e.target.value, `New money columns count in ${e.target.value}`)}>
            {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </Select>
        </Row>
      </Pane>

      <Pane id="ws-links" title="Public links">
        <Row id="ws-days" title="A new link works for" hint="Days, unless the person making it picks a date. Links you already shared keep theirs.">
          <span className="sx-ws-unit">
            <Input aria-labelledby="ws-days-l" aria-describedby="ws-days-h" type="number" min={1} max={366} inputMode="numeric" className="sx-ws-days"
              key={s.linkExpiryDays} defaultValue={s.linkExpiryDays} disabled={off} onBlur={(e) => saveDays(e.currentTarget)} onKeyDown={onEnter} />
            <span className="sx-row-meta" aria-hidden>days</span>
          </span>
        </Row>
      </Pane>
    </div>
  );
}

