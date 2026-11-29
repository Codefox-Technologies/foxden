"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Cloud, Link2, Link2Off } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { useConfirm } from "@brand/react/Dialog";
import { SettingsRow } from "../components";
import { ImportPhotosRow } from "./import-photos-row";

/** Microsoft 365 beside Google: the same rows, connect, disconnect and photo import. */
export function MicrosoftConnectCard({
  provider,
  connected,
  accountEmail,
}: {
  provider: "mock" | "microsoft";
  connected: boolean;
  accountEmail: string | null;
}) {
  const t = useTranslations("microsoft");
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, startTransition] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();

  const disconnect = async () => {
    if (
      !(await confirm({ title: t("disconnectTitle"), message: t("disconnectMessage"), confirmLabel: t("disconnect") }))
    )
      return;
    startTransition(async () => {
      try {
        const res = await fetch("/api/integrations/microsoft/disconnect", { method: "POST" });
        if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
        toast(tt("disconnected"), { tone: "success" });
        router.refresh();
      } catch (error) {
        fail(tt("disconnectFailed"), error);
      }
    });
  };

  return (
    <div className="divide-y divide-border/60">
      {provider === "mock" ? (
        <div className="mb-4 flex items-start gap-3 rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] px-4 py-3">
          <Cloud className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">{t("providerMock")}</p>
        </div>
      ) : null}
      <SettingsRow
        icon={connected ? Link2 : Link2Off}
        title={t("title")}
        description={t("subtitle")}
        status={
          <Badge tone={connected ? "good" : "outline"} className="max-w-full truncate">
            {connected ? t("connected", { email: accountEmail ?? "-" }) : t("notConnected")}
          </Badge>
        }
        actions={
          connected ? (
            provider === "microsoft" ? (
              <Button variant="secondary" size="sm" onClick={disconnect} disabled={pending}>
                <Link2Off className="size-3.5" />
                {t("disconnect")}
              </Button>
            ) : undefined
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => (window.location.href = "/api/integrations/microsoft/connect")}
            >
              <Link2 className="size-3.5" />
              {t("connect")}
            </Button>
          )
        }
      />

      {connected ? <ImportPhotosRow provider="microsoft" /> : null}
    </div>
  );
}
