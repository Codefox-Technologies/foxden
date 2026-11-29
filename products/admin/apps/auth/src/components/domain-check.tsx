"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Field, Input } from "@brand/react/controls";
import { CopyRow } from "@brand/react/Frame";
import { Dot } from "@brand/react/Marks";
import { Alert } from "@brand/react/Notice";
import { checkDomainAction } from "@/app/(console)/server-actions";
import type { DomainCheck } from "@/modules/server-control/dns";

const WORDS = { here: "Points at this server", found: "Is in DNS", elsewhere: "Points somewhere else", missing: "Not in DNS yet" } as const;
const TONE = { here: "success", found: "success", elsewhere: "urgent", missing: "attention" } as const;

/**
 * The domain a suite moves to, with the question worth asking first: does every product's new name already point at
 * this server? Every product is a name under the domain, so one wildcard record covers them all, and products added
 * later too. The check changes nothing: it shows that one record, asks again by itself until it is live, and names any
 * product whose own older record would win over the wildcard.
 */
export function DomainField({ current }: { current: string | null }) {
  const [domain, setDomain] = useState(current ?? "");
  const [check, setCheck] = useState<DomainCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setBusy(true); setError(null);
    try {
      const answer = await checkDomainAction(domain);
      if (answer.ok) setCheck(answer.check); else { setCheck(null); setError(answer.error); }
    } catch {
      setError("Admin could not run the check. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  // Once a check has run, ask again every 15 seconds for up to 10 minutes, until the record is in place.
  const lookRef = useRef(look);
  lookRef.current = look;
  const watching = check !== null && !check.ready;
  useEffect(() => {
    if (!watching) return;
    const started = Date.now();
    const timer = setInterval(() => { if (Date.now() - started > 600_000) clearInterval(timer); else void lookRef.current(); }, 15_000);
    return () => clearInterval(timer);
  }, [watching]);
  return <>
    <Field label="Domain" hint="For example, company.com. Each product gets a name under it.">
      <Input name="domain" placeholder="company.com" value={domain} onChange={(event) => { setDomain(event.target.value); setCheck(null); }} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
    </Field>
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary" size="sm" onClick={look} loading={busy} loadingLabel="Checking…" disabled={!domain.trim()}>Check DNS</Button>
      <span className="fx-hint">Reads DNS. Changes nothing.</span>
    </div>
    {error && <Alert tone="danger" title="The check did not run">{error}</Alert>}
    {check && <>
      <Alert tone={check.ready ? "success" : "warning"} title={check.ready ? "Every product's name reaches this server" : "The record is not in place yet"}>
        {check.ready
          ? "You can move now."
          : "Add this record at your DNS provider. It covers every product. Moving before it is live leaves products unreachable. Admin checks every 15 seconds."}
      </Alert>
      <div className="grid gap-2" aria-label="The DNS record this move needs">
        <CopyRow label="Type" value="A" />
        <CopyRow label="Name" value={check.wildcard.host} hint="Most providers add your domain: type only the part before it, such as *." />
        {check.expected.length > 0
          ? <CopyRow label="Address" value={check.expected[0]!} hint={check.expected.length > 1 ? `Or ${check.expected.slice(1).join(", ")}.` : undefined} />
          : <p className="fx-hint">Address: this server's public IP address.</p>}
      </div>
      {check.hosts.filter((host) => host.state === "elsewhere").map((host) => <Alert key={host.host} tone="warning" title={`${host.host} has its own record`}>
        It points at {host.found.join(", ")}, and a record of its own wins over the wildcard. Delete it or point it at this server.
      </Alert>)}
      <details>
        <summary className="fx-hint">Each product's name</summary>
        <ul className="grid gap-2" aria-label="The names this move needs">
          {check.hosts.map((host) => <li key={host.host} className="flex flex-wrap items-center justify-between gap-2">
            <code className="fx-code">{host.host}</code>
            <Dot tone={TONE[host.state]}>{WORDS[host.state]}</Dot>
          </li>)}
        </ul>
      </details>
    </>}
  </>;
}
