import { Chip } from "@/packages/brand/react/controls";
import { CopyRow } from "@/packages/brand/react/Frame";
import type { RecordToAdd } from "@/lib/mail/dns";
import { RECORD_ABOUT, RECORD_STATE_COPY } from "@/lib/mail/words";
import type { OutreachDomainCheck } from "@/lib/outbound/domains";

function ToAdd({ record }: { record: RecordToAdd }) {
  return (
    <div className="growth-record-add">
      <CopyRow label={`${record.type} record name`} value={record.name} />
      {record.value ? (
        <CopyRow label={`${record.type} record value`} value={record.value} hint={record.priority !== undefined ? `Priority ${record.priority}` : undefined} />
      ) : (
        <p className="fx-settings-hint">Its value comes from your mail provider: its setup page shows it for this domain.</p>
      )}
    </div>
  );
}

const ABOUT = {
  mx: { label: "Mail servers (MX)", about: "Where replies arrive. A domain that takes no mail cannot be written from." },
  web: { label: "The web address", about: "Advice only: a curious reader who opens it should land on your company's site." },
} as const;

const WEB_TONE = { pass: "success", fail: "warning", unknown: "neutral" } as const;
const WEB_LABEL = { pass: "Forwards", fail: "Not forwarding", unknown: "Not confirmed" } as const;

/** MX first: replies must arrive. */
export function OutreachDomainChecks({ checks }: { checks: OutreachDomainCheck }) {
  const parts = [
    { key: "mx", record: checks.mx, about: ABOUT.mx },
    { key: "spf", record: checks.spf, about: RECORD_ABOUT.spf },
    { key: "dkim", record: checks.dkim, about: RECORD_ABOUT.dkim },
    { key: "dmarc", record: checks.dmarc, about: RECORD_ABOUT.dmarc },
  ];
  return (
    <div className="growth-stack">
      {parts.some((p) => p.record.add.length > 0) && <p className="fx-settings-hint">Add each record below at your DNS provider. Some providers want only the part of a name before your company&apos;s domain.</p>}
      <div className="growth-records">
        {parts.map(({ key, record, about }) => {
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
        <section className="growth-record" aria-label={ABOUT.web.label}>
          <div className="growth-record-head">
            <span className="fx-settings-label">{ABOUT.web.label}</span>
            <Chip size="sm" tone={WEB_TONE[checks.web.state]}>
              {WEB_LABEL[checks.web.state]}
            </Chip>
            <span className="fx-settings-hint">{ABOUT.web.about}</span>
          </div>
          <p className="growth-record-sentence">{checks.web.sentence}</p>
        </section>
      </div>
    </div>
  );
}
