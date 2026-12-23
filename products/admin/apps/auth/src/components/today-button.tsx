"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { buttonClass } from "@brand/react/controls";
import { Drawer, DrawerHeader } from "@brand/react/Dialog";
import { Icon } from "@brand/react/icons";
import { LocalTime } from "@brand/react/LocalTime";
import { TodayPanel } from "@brand/react/TodayPanel";

const SOURCE = { url: "/api/today", signIn: "/signin?next=/today" };

/** Hangs on the side of the page and opens the person's day beside it. `page`: the Home that draws it in full. */
export function TodayButton({ page }: { page: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="admin-today" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon name="calendar-check" size={16} /><span>Today</span>
      </button>
      <Suspense><Asked onAsk={() => setOpen(true)} /></Suspense>
      <Drawer open={open} onClose={() => setOpen(false)}>
        <DrawerHeader title="Today" subtitle={<LocalTime at={new Date()} format="date" />}
          actions={page && <a className={buttonClass({ variant: "secondary", size: "sm" })} href={page}>Open in Work</a>} />
        <div className="admin-today-body">{open && <TodayPanel source={SOURCE} />}</div>
      </Drawer>
    </>
  );
}

/** `/today` leads here with `?today=1`, which leaves the address once it is read. */
function Asked({ onAsk }: { onAsk: () => void }) {
  const asked = useSearchParams().get("today") !== null;
  useEffect(() => {
    if (!asked) return;
    onAsk();
    const url = new URL(window.location.href);
    url.searchParams.delete("today");
    window.history.replaceState(null, "", url);
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
