import { getTranslations } from "next-intl/server";
import { buttonClass } from "@brand/react/controls";
import { RecordNotFound } from "@/components/route-states";

/**
 * What a find page says while Fennec has not filed the thing yet. The worker files a submission or matches a
 * meeting a minute or two after it arrives, so the usual cause is that the link was followed early: the first
 * action is to look again (a document load, so the lookup runs afresh), the second a way back into Fennec.
 */
export async function NotFiledYet({ what, path }: { what: "response" | "meeting"; path: string }) {
  const t = await getTranslations("sourceFind");
  const back = what === "response" ? { href: "/leads", label: t("leads") } : { href: "/", label: t("overview") };
  return (
    <RecordNotFound
      title={t("title")}
      hint={what === "response" ? t("leadHint") : t("meetingHint")}
      action={
        // A plain anchor: a client navigation to the page already open may be answered from the router's cache.
        <a href={path} className={buttonClass({ variant: "primary" })}>
          {t("tryAgain")}
        </a>
      }
      links={[back]}
    />
  );
}
