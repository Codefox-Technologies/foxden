"use client";
import { useEffect, useState } from "react";
import type { ProviderQuality } from "@/lib/calls/quality-read";
import { ISSUE_WORDS, RATING_ISSUES } from "@/lib/calls/rating";
import { EmptyState, LoadFailed } from "../components/States";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import styles from "./Reports.module.css";

const DAYS = 14;
const PROVIDER: Record<string, string> = { twilio: "Twilio", telnyx: "Telnyx" };
const num = (n: number | null, unit = "") => n === null ? "–" : `${n}${unit}`;

/**
 * Anselm: how calls sounded over the last two weeks, by phone provider: the agents' wrap-up ratings beside
 * what their browsers measured. A server runs one provider at a time, so a provider A/B test reads here as two rows.
 */
export function CallQuality() {
  const [data, setData] = useState<{ providers: ProviderQuality[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/reports/call-quality?days=${DAYS}`, { credentials: "same-origin", cache: "no-store" })
      .then(r => r.ok ? r.json() : Promise.reject(r.status)).then(body => { if (live) setData(body); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const rows = data?.providers ?? [];
  return <section className="fx-card" aria-label="Call quality" data-call-quality>
    <CardHeader title="Call quality" aside={`The last ${DAYS} days, by phone provider: the agents’ ratings at wrap-up and what their browsers measured.`} />
    {failed ? <CardBody><LoadFailed bare message="Call quality didn’t load. Reload the page to try again." /></CardBody>
      : !data ? null
      : !rows.length ? <CardBody><EmptyState bare hint="No call was rated or measured in the last two weeks." /></CardBody>
      : <Table caption="Call quality by provider">
        <THead><Tr><Th>Provider</Th><Th numeric>Rated</Th><Th numeric>Average</Th><Th numeric>Rated 1 or 2</Th>
          {RATING_ISSUES.map(issue => <Th key={issue} numeric>{ISSUE_WORDS[issue]}</Th>)}
          <Th numeric>Measured</Th><Th numeric>Jitter</Th><Th numeric>Round trip</Th><Th numeric>Made up</Th></Tr></THead>
        <TBody>{rows.map(p => <Tr key={p.driver}>
          <Th scope="row">{PROVIDER[p.driver] ?? p.driver}</Th><Td numeric>{p.rated}</Td><Td numeric>{num(p.averageScore, " / 5")}</Td>
          <Td numeric>{p.scores[0] + p.scores[1]}</Td>
          {RATING_ISSUES.map(issue => <Td key={issue} numeric>{p.issues[issue]}</Td>)}
          <Td numeric>{p.measured.calls}</Td><Td numeric>{num(p.measured.jitterMs, " ms")}</Td><Td numeric>{num(p.measured.roundTripMs, " ms")}</Td>
          <Td numeric>{num(p.measured.concealedPct, "%")}</Td></Tr>)}</TBody>
      </Table>}
    <CardBody><p className={styles.muted}><strong>Measured</strong> figures are medians over the calls, each call’s last reading in the agent’s browser:
      jitter and round trip on the agent’s connection, and <strong>made up</strong>, the share of the callee’s sound the browser had to fill in for missing audio.</p></CardBody>
  </section>;
}
