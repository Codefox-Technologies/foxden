"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Mail } from "lucide-react";
import { Button, Field, Select, buttonClass } from "@brand/react/controls";
import { CopyField } from "@brand/react/copy";
import { SkeletonText } from "@brand/react/Skeleton";
import { AppAction } from "@brand/react/OtherApp";
import { offerMeetingAction } from "@/app/(crm)/offer-meeting-action";
import type { BookingOffer, BookingRecord } from "@/modules/integrations/arctic/booking";

export function OfferMeetingBody({ record, sender }: { record: BookingRecord; sender: string }) {
  const t = useTranslations("offerMeeting");
  const [offer, setOffer] = useState<BookingOffer | "loading" | "failed">("loading");
  const [chosen, setChosen] = useState(0);
  const { kind, id } = record;
  const ask = useCallback(() => {
    setOffer("loading");
    offerMeetingAction({ kind, id }).then(
      (answer) => setOffer(answer && answer.state !== "silent" ? answer : "failed"),
      () => setOffer("failed"),
    );
  }, [kind, id]);
  useEffect(ask, [ask]);

  if (offer === "loading") return <SkeletonText lines={3} />;
  if (offer === "failed") {
    return (
      <div className="space-y-4">
        <p className="text-sm">{t("failed")}</p>
        <Button onClick={ask}>{t("again")}</Button>
      </div>
    );
  }
  const link = offer.links[chosen] ?? offer.links[0];
  if (offer.state !== "ready" || !link) {
    return (
      <div className="space-y-4">
        <p className="text-sm">{t(offer.state === "server" ? "server" : offer.state === "calendar" ? "calendar" : "none")}</p>
        {offer.state === "server" ? null : (
          <AppAction app="recall" variant="primary" href={offer.arcticUrl}>
            {t(offer.state === "calendar" ? "connect" : "make")}
          </AppAction>
        )}
      </div>
    );
  }

  const { firstName, email } = offer.guest;
  const name = firstName.trim();
  const body = t("mailBody", { name: name || "there", link: link.url, sender }).replace(/\n/g, "\r\n");
  const mailto = `mailto:${encodeURIComponent(email ?? "")}?subject=${encodeURIComponent(t("mailSubject", { title: link.title }))}&body=${encodeURIComponent(body)}`;
  return (
    <div className="space-y-4">
      {offer.links.length > 1 ? (
        <Field label={t("which")}>
          <Select value={String(chosen)} onChange={(e) => setChosen(Number(e.target.value))}>
            {offer.links.map((l, i) => (
              <option key={l.url} value={i}>
                {t("option", { title: l.title, minutes: l.durationMin })}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <p className="text-sm font-medium">{t("option", { title: link.title, minutes: link.durationMin })}</p>
      )}
      <CopyField value={link.url} label={t("link")} action={t("copy")} />
      <p className="text-sm text-muted-foreground">{t(email ? "known" : "asks", { name: name || t("they") })}</p>
      {email ? (
        <a href={mailto} className={buttonClass({ variant: "primary" })}>
          <Mail className="size-4" aria-hidden />
          {t("email", { name: name || email })}
        </a>
      ) : null}
    </div>
  );
}
