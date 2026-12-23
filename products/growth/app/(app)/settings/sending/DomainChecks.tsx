import { Chip } from "@/packages/brand/react/controls";
import { CopyRow } from "@/packages/brand/react/Frame";
import type { DomainCheck, RecordToAdd } from "@/lib/mail/dns";
import { RECORD_ABOUT, RECORD_STATE_COPY } from "@/lib/mail/words";

const RECORDS = ["spf", "dkim", "dmarc"] as const;

function ToAdd({ record }: { record: RecordToAdd }) {
  return (
    <div className="growth-record-add">
      <CopyRow label={`${record.type} record name`} value={record.name} />
      {record.value ? (
        <CopyRow label={`${record.type} record value`} value={record.value} hint={record.priority !== undefined ? `Priority ${record.priority}` : undefined} />
      ) : (
        <p className="fx-settings-hint">The value is on your mail provider's setup page.</p>
      )}
    </div>
  );
}

export function DomainChecks({ checks }: { checks: DomainCheck }) {
  return (
    <div className="growth-stack">
      {RECORDS.some((key) => checks[key].add.length > 0) && (
        <p className="fx-settings-hint" title="Some providers want only the part of a name before your company's domain.">Add each record below at your DNS provider.</p>
      )}
      {checks.note && <p className="growth-muted growth-measure">{checks.note}</p>}
      <div className="growth-records">
        {RECORDS.map((key) => {
          const record = checks[key];
          const about = RECORD_ABOUT[key];
          const state = RECORD_STATE_COPY[record.state];
          return (
            <section className="growth-record" key={key} aria-label={about.label}>
              <div className="growth-record-head">
                <span className="fx-settings-label">{about.label}</span>
                <Chip size="sm" tone={state.tone}>
                  {state.label}
                </Chip>
                <span className="fx-settings-hint">{about.about}</span>
              </div>
              <p className="growth-record-sentence">{record.sentence}</p>
              {record.add.map((add) => (
                <ToAdd key={`${add.type} ${add.name}`} record={add} />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
