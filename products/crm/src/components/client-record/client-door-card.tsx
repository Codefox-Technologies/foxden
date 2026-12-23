import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { AppNote } from "@brand/react/OtherApp";
import { CopyButton } from "@brand/react/copy";
import { RecordCard } from "@/components/record/parts";
import { formatDate, timeAgo } from "@/components/ui";
import { db } from "@/db/client";
import { clientDoor, mayRunDoor } from "@/modules/library/client-door";
import { LetInMenu, ShutOutButton } from "./client-door-buttons";

type Props = { companyId: string; client: boolean; user: { id: string }; people: { contactId: string; name: string; email: string | null }[] };

/**
 * Which of a client's people can sign in and see what is shared with them (the client door, which Library keeps).
 * Drawn for a client, or where somebody is let in already; not at all while Library is not connected.
 */
export function ClientDoorCard(props: Props) {
  return (
    <Suspense fallback={null}>
      <Card {...props} />
    </Suspense>
  );
}

async function Card({ companyId, client, user, people }: Props) {
  const [t, locale, door, may] = await Promise.all([getTranslations("companies.clientDoor"), getLocale(), clientDoor(companyId), mayRunDoor(db, companyId, user.id)]);
  if (door.state === "off" || (door.state === "silent" && !client)) return null;
  if (door.state === "silent")
    return (
      <RecordCard id="client-sign-in" title={t("title")}>
        <AppNote app="library" state="silent" className="px-5 py-4">{t("silent")}</AppNote>
      </RecordCard>
    );
  if (!door.people.length && !(client && may)) return null;
  const inNow = new Set(door.people.map((p) => p.email));
  const others = people.flatMap((p) => (p.email && !inNow.has(p.email.trim().toLowerCase()) ? [{ contactId: p.contactId, name: p.name, email: p.email }] : []));
  return (
    <RecordCard id="client-sign-in" title={t("title")} head={may && door.mail && others.length ? <LetInMenu companyId={companyId} people={others} /> : null}>
      {door.people.length ? (
        <ul className="divide-y divide-border/60">
          {door.people.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{p.name}</p>
                <p className="text-xs break-words text-muted-foreground">
                  {p.email} · {p.lastInAt ? t("lastIn", { ago: timeAgo(new Date(p.lastInAt), locale) }) : t("neverIn")} · {t("letInBy", { name: p.by, date: formatDate(p.at, locale) })}
                </p>
              </div>
              {may ? <ShutOutButton companyId={companyId} personId={p.id} name={p.name} email={p.email} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-4 text-sm text-muted-foreground">{t(!door.mail ? "noMail" : others.length ? "empty" : "nobodyWithAddress")}</p>
      )}
      {door.people.length ? (
        <p className="flex flex-wrap items-center gap-2 border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">
          <span className="break-all">{t("address", { address: door.address })}</span>
          <CopyButton value={door.address} label={t("copy")} />
        </p>
      ) : null}
    </RecordCard>
  );
}
