"use client";

import NextLink from "next/link";
import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { StateMark } from "@/components/moments/StateMark";
import { KIND_WORDS } from "@/components/outward/WaitingForYou";
import type { UndatedItem } from "@/lib/social/calendar-faces";
import { ItemThumb } from "./ItemThumb";

function groups(items: readonly UndatedItem[]): [string, UndatedItem[]][] {
  const by = new Map<string, UndatedItem[]>();
  for (const i of items) by.set(i.words, [...(by.get(i.words) ?? []), i]);
  return [...by];
}

export function NoDate({ items, accent }: { items: readonly UndatedItem[]; accent: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`No date, ${items.length}`}>
        <Icon name="inbox" /> <span className="growth-cal-nodate-word">No date</span> <span className="growth-cal-count">{items.length}</span>
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="sm" aria-label="No date yet">
        <DrawerHeader title="No date yet" />
        <div className="growth-cal-drawer-body">
          {items.length ? (
            groups(items).map(([words, rows]) => (
              <section key={words} className="growth-cal-nodate-group" aria-label={words}>
                <h3 className="growth-cal-drawer-h">
                  <StateMark state={rows[0].waiting ? "waiting" : "draft"} label={words} /> <span className="growth-cal-count">{rows.length}</span>
                </h3>
                <ul className="growth-cal-nodate">
                  {rows.map((i) => (
                    <li key={i.key}>
                      <NextLink href={i.href} className="growth-cal-nodate-row" data-waiting={i.waiting || undefined}>
                        <ItemThumb kind={i.kind} picture={i.picture} accent={accent} />
                        <span className="growth-cal-nodate-main">
                          <span className="growth-cal-nodate-title">{i.title}</span>
                          <span className="growth-cal-nodate-kind">{KIND_WORDS[i.kind]}</span>
                        </span>
                        <Icon name="chevron-right" size={16} />
                      </NextLink>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <p className="growth-muted">Everything has a day.</p>
          )}
        </div>
      </Drawer>
    </>
  );
}
