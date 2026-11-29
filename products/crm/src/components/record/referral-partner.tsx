import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowUpRight } from "lucide-react";
import { AttributionForm } from "@/components/attribution-form";
import { Popup } from "@/components/popup";
import { Badge } from "@/components/ui";
import { RecordCard } from "./parts";

/**
 * The referral partner card, the same on the lead, the person, the company and
 * the opportunity: who introduced the record, changed from a dialog. The opportunity adds its split,
 * referral period and payouts under it (`children`). Drawn only while the
 * partners module is on; the page decides.
 */
export async function ReferralPartner({
  entity,
  entityId,
  attribution,
  conflict,
  children,
}: {
  entity: "lead" | "contact" | "company" | "deal";
  entityId: string;
  attribution: { current: { id: string; name: string } | null; options: { id: string; name: string }[] };
  /** Who introduced it is in question. */
  conflict: boolean;
  children?: ReactNode;
}) {
  const [ta, t] = await Promise.all([getTranslations("attribution"), getTranslations("record.partner")]);
  const { current } = attribution;
  // The credited partner stays offered even when it has since ended, so the
  // select never silently lands on another one.
  const options = current && !attribution.options.some((o) => o.id === current.id) ? [current, ...attribution.options] : attribution.options;
  return (
    <RecordCard
      title={ta("title")}
      head={
        <Popup label={current ? t("change") : t("credit")} variant="link" title={ta("title")} description={ta(`hint.${entity}`)}>
          {conflict ? <p className="mb-3 text-sm text-warning-700">{ta("conflict")}</p> : null}
          <AttributionForm
            entity={entity}
            entityId={entityId}
            currentId={current?.id ?? ""}
            options={options}
            noneLabel={ta("none")}
            saveLabel={ta("save")}
            closeDialogOnSuccess
          />
        </Popup>
      }
    >
      <div className="space-y-2 px-5 py-4">
        {current ? (
          <Link href={`/partners/${current.id}`} className="inline-flex items-center gap-1 text-sm font-semibold text-foreground hover:text-accent-700">
            {current.name}
            <ArrowUpRight size={14} aria-hidden className="text-accent-700" />
          </Link>
        ) : (
          <p className="text-sm text-muted-foreground">{ta("none")}</p>
        )}
        {conflict ? <Badge tone="warning">{ta("conflict")}</Badge> : null}
      </div>
      {children}
    </RecordCard>
  );
}
