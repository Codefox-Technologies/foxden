import type { ReactNode } from "react";
import { Chip } from "@brand/react/controls";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { formatDate } from "@codefox/shared/format/index.ts";
import { AppLabel } from "@/components/app-mark";
import { MEDIUM_WORDS, differsWords, stopsWords, whyWords } from "@/lib/do-not-contact-words";
import type { RefusedAddress } from "@/modules/do-not-contact/gather";

const day = (iso: string) => formatDate(iso, { timeZone: "UTC" });

export function RefusedAddresses({ caption, addresses, toolbar }: { caption: string; addresses: readonly RefusedAddress[]; toolbar?: ReactNode }) {
  return (
    <Table embedded stack caption={caption} toolbar={toolbar}>
      <THead><Tr><Th>Address</Th><Th>App</Th><Th>Stops</Th><Th>Why</Th><Th>Since</Th><Th>Where apps differ</Th></Tr></THead>
      <TBody>
        {addresses.flatMap((a) => a.refusals.map((r, at) => (
          <Tr key={`${a.medium} ${a.address} ${at}`}>
            <Td><IdentCell title={a.address} sub={MEDIUM_WORDS[a.medium]} /></Td>
            <Td><AppLabel appId={r.app} className="whitespace-nowrap" /></Td>
            <Td>{r.liftedAt ? <Chip tone="neutral">Allowed again {day(r.liftedAt)}</Chip> : stopsWords(r)}</Td>
            <Td>{whyWords(r)}</Td>
            <Td>{r.at ? day(r.at) : "Not known"}{r.expiresAt && !r.liftedAt ? `, until ${day(r.expiresAt)}` : ""}</Td>
            <Td>{at === 0 ? a.differs.map((d) => <Chip key={d.app} tone="warning">{differsWords(d)}</Chip>) : null}</Td>
          </Tr>
        )))}
      </TBody>
    </Table>
  );
}
