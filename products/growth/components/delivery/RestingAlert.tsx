import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { HEAD } from "@/lib/brand/head";
import { cannotWordsFor } from "@/lib/delivery/words";

export function RestingAlert({ main, fallback, link }: { main: { id: string; name: string; restCause: string | null; restingUntil: Date | null; since: Date | null }; fallback: { name: string; usable: boolean } | null; link: boolean }) {
  return (
    <Alert tone="warning" title={`${main.name} is resting`} role="note" live="off">
      {cannotWordsFor(main.name, main.restCause)}
      {main.since ? (
        <>
          {" "}
          at <LocalTime at={main.since.toISOString()} format="time" />
        </>
      ) : null}
      .{" "}
      {fallback?.usable ? `Emails go through ${fallback.name} until it answers again` : "Emails through it wait until it answers again"}; {HEAD.name} checks every five minutes
      {main.restingUntil ? (
        <>
          {" "}
          (next at <LocalTime at={main.restingUntil.toISOString()} format="time" />)
        </>
      ) : null}
      .{" "}
      {link ? (
        <Link asChild>
          <NextLink href={`/settings/sending/services/${main.id}`}>See {main.name}</NextLink>
        </Link>
      ) : null}
    </Alert>
  );
}
