import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { StateMark } from "@/components/moments/StateMark";
import type { User } from "@/lib/auth/session";
import { waitingWords } from "@/lib/outward/words";
import { decidesReport, reportAsked, reportWaits, type listReports } from "@/lib/results-reports/reports";
import { periodKeyLabel, whenWords } from "@/lib/results-reports/schedule";
import { REPORT_STATE_WORDS, REPORT_WORDS } from "@/lib/results-reports/words";

export function MailsTable({ rows, user }: { rows: Awaited<ReturnType<typeof listReports>>; user: User }) {
  return (
    <Table caption="Results mails" embedded stack="line">
      <THead>
        <Tr>
          <Th>Mail</Th>
          <Th>To</Th>
          <Th>Last sent</Th>
          <Th>Next</Th>
          <Th>State</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map(({ report: r, recipients, lastSend }) => {
          const waits = reportWaits(
            r,
            recipients.some((x) => x.pending),
          );
          const count = (k: string) => recipients.filter((x) => x.kind === k).length;
          const to = [
            count("member") ? `${count("member")} here` : null,
            count("address") ? `${count("address")} outside` : null,
            count("destination") ? `${count("destination")} ${count("destination") === 1 ? "channel" : "channels"}` : null,
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <Tr key={r.id}>
              <Td>
                <span className="growth-sharing-name">
                  <span>
                    <Link asChild>
                      <NextLink href={waits ? `/review/results_report/${encodeURIComponent(r.id)}` : `/results/reports/mails/${r.id}`}>{r.name}</NextLink>
                    </Link>
                  </span>
                  <span className="growth-muted">{whenWords(r)}</span>
                </span>
              </Td>
              <Td label="To" className="growth-rv-nowrap">
                {to || "Nobody"}
              </Td>
              <Td label="Last sent" className="growth-rv-nowrap">
                {lastSend ? (
                  lastSend.state === "not_sent" ? (
                    REPORT_WORDS.notSent
                  ) : (
                    `${periodKeyLabel(lastSend.periodKey)}, ${lastSend.recipients} sent`
                  )
                ) : (
                  <span className="growth-muted">Never</span>
                )}
              </Td>
              <Td label="Next" className="growth-rv-nowrap">
                {r.nextAt ? <LocalTime at={r.nextAt.toISOString()} tz={r.timeZone} zone={false} /> : <span className="growth-muted">Not planned</span>}
              </Td>
              <Td label="State">
                {waits ? (
                  <StateMark state="waiting" label={waitingWords(decidesReport(user, reportAsked(r), recipients))} />
                ) : (
                  <Chip tone={r.state === "on" ? "success" : "neutral"}>{REPORT_STATE_WORDS[r.state]}</Chip>
                )}
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}
