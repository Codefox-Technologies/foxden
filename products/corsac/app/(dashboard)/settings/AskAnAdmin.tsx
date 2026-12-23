import { db } from "@/lib/db/client";
import { listActiveAdmins } from "@/lib/members/list";

const SHOWN = 3;

export default async function AskAnAdmin({ lead = "Ask a manager" }: { lead?: string }) {
  const admins = await listActiveAdmins(db);
  // The last-admin invariant keeps this non-empty; the fallback is for a broken roster.
  if (admins.length === 0) return <>Ask whoever runs Corsac for this instance.</>;
  const shown = admins.slice(0, SHOWN);
  const more = admins.length - shown.length;
  return (
    <>
      {lead}:{" "}
      {shown.map((a, i) => (
        <span key={a.id}>
          {i > 0 && (i === shown.length - 1 && more === 0 ? " or " : ", ")}
          <a className="fx-link" href={`mailto:${a.email}`}>{a.name || a.email}</a>
        </span>
      ))}
      {more > 0 && ` and ${more} more`}.
    </>
  );
}
