import { and, asc, eq } from "drizzle-orm";
import { NoAccess } from "@/packages/brand/react/Notice";
import { PageHead } from "@/components/shell/PageHead";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

const TITLE = "This page is for managers";

/** A settings page only a person who can manage Growth may open (`requireManagerPageUser`): why, and who to ask. */
export default async function SettingsForbidden() {
  // A few names are enough to ask, and a page that cannot read them still says the rest.
  const managers = await getDb().select({ name: users.name }).from(users).where(and(eq(users.role, "admin"), eq(users.kind, "person"))).orderBy(asc(users.name)).limit(3).catch(() => []);
  const ask = managers.length ? new Intl.ListFormat("en-GB", { type: "disjunction" }).format(managers.map((m) => m.name)) : "one of them";
  return (
    <>
      <title>{TITLE}</title>
      <NoAccess
        title={TITLE}
        head={<PageHead title={TITLE} composition="record" />}
        hint={`Only a person who can manage ${HEAD.place} can open it. To see or change something here, ask ${ask}.`}
        links={[{ href: "/settings/sending", label: "Back to Settings" }]}
      />
    </>
  );
}
