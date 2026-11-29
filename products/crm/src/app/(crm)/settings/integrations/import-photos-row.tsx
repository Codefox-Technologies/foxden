"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { Button } from "@/components/ui";

/** Fill contact photos from the connected provider's directory, on either card. */
export function ImportPhotosRow({ provider }: { provider: "google" | "microsoft" }) {
  const t = useTranslations("google");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();

  const importPhotos = () =>
    startTransition(async () => {
      try {
        const res = await fetch(`/api/integrations/${provider}/import-photos`, { method: "POST" });
        if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
        const data = (await res.json()) as { updated?: number; note?: string };
        if (data.note === "reconnect") toast(t("photosReconnect"));
        else if (data.note) toast(t("photosMockNote"));
        else toast(t("photosImported", { count: data.updated ?? 0 }), { tone: "success" });
        router.refresh();
      } catch (error) {
        fail(tt("photosFailed"), error);
      }
    });

  return (
    <div className="flex flex-col gap-3 py-4 pl-11 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">{t("importPhotos")}</p>
      </div>
      <Button className="w-full shrink-0 sm:w-auto" variant="secondary" size="sm" onClick={importPhotos} disabled={pending}>
        <Download className="size-3.5" />
        {t("importPhotos")}
      </Button>
    </div>
  );
}
