"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@brand/react/Popover";
import { buttonClass } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { setDefaultDashboardAction } from "./actions";

/** What the menu offers here, decided by the page from the viewer's role and the two defaults. */
export type DefaultItem = "setMine" | "clearMine" | "setEveryone" | "clearEveryone";

/**
 * One of the default items, saved: a refusal is a toast, a success says so and
 * redraws the page. Shared by the built-in page's Default menu and a
 * dashboard's own ⋯ (Corwin). Resolves true when it was saved.
 */
export function useChooseDefault(dashboardId: string | null) {
  const t = useTranslations("dashboards");
  const router = useRouter();
  return async (item: DefaultItem): Promise<boolean> => {
    const target = item.startsWith("set") && dashboardId ? dashboardId : "overview";
    const result = await setDefaultDashboardAction(target, item.endsWith("Mine") ? "me" : "everyone");
    if (result.error) {
      toast(result.error, { tone: "danger" });
      return false;
    }
    toast(t("defaultSaved"), { tone: "success" });
    router.refresh();
    return true;
  };
}

/**
 * "Default": what /dashboard opens, for the viewer, or (an admin, on a
 * dashboard published for everyone) for the whole team. Clearing goes back to
 * the built-in Sales overview. Nothing to offer draws nothing.
 */
export function DefaultDashboardMenu({ dashboardId, items }: { dashboardId: string | null; items: readonly DefaultItem[] }) {
  const t = useTranslations("dashboards");
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const chooseDefault = useChooseDefault(dashboardId);
  if (items.length === 0) return null;
  const choose = (item: DefaultItem) =>
    start(async () => {
      if (await chooseDefault(item)) setOpen(false);
    });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={buttonClass({ variant: "secondary" })} disabled={pending}>
        {t("defaultMenu")}
        <ChevronDown className="size-4" aria-hidden />
      </PopoverTrigger>
      <PopoverContent aria-label={t("defaultMenuLabel")} className="w-72 max-w-[calc(100vw-2rem)] p-2">
        <ul>
          {items.map((item) => (
            <li key={item}>
              <button
                type="button"
                disabled={pending}
                onClick={() => choose(item)}
                className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-secondary disabled:opacity-60"
              >
                <span className="block font-medium">{t(`defaultItems.${item}`)}</span>
                <span className="block text-xs text-muted-foreground">{t(`defaultHints.${item}`)}</span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Reset to the team's" on a dashboard that is the viewer's own default and
 * not the team's (Corwin): clears their choice, so /dashboard opens what
 * everyone else's does.
 */
export function ResetDefaultButton() {
  const t = useTranslations("dashboards");
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className={buttonClass({ variant: "ghost" })}
      disabled={pending}
      title="This report is your own default. This goes back to the team's."
      onClick={() =>
        start(async () => {
          const result = await setDefaultDashboardAction("overview", "me");
          if (result.error) return void toast(result.error, { tone: "danger" });
          toast(t("defaultSaved"), { tone: "success" });
          router.refresh();
        })
      }
    >
      Reset to the team's
    </button>
  );
}
