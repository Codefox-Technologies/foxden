"use client";

import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { SettingsMenu } from "@/packages/brand/react/Layouts";
import { PageHead } from "@/components/shell/PageHead";
import { configGroupsFor, type SettingsAccess } from "./areas";

const Access = createContext<SettingsAccess | null>(null);

export function SettingsAccessProvider({ access, children }: { access: SettingsAccess; children: ReactNode }) {
  return <Access.Provider value={access}>{children}</Access.Provider>;
}

/** `className` is the content's; `band` closes the head. */
export function SettingsPage({ className, band, children, ...head }: ComponentProps<typeof PageHead> & { band?: ReactNode }) {
  const access = useContext(Access);
  const path = usePathname();
  return (
    <div className="wl-page sx-set">
      <PageHead {...head}>{band}</PageHead>
      {/* The library's SettingsLayout laid out here, because its own links load the page afresh. */}
      <div className="fx-settings-layout-frame">
        <div className="fx-settings-layout">
          <SettingsMenu label="Settings" linkAs={Link} nav={access ? configGroupsFor(access, path) : []} />
          <div className="fx-settings-layout-content"><div className={["sx-cfg-page", className].filter(Boolean).join(" ")}>{children}</div></div>
        </div>
      </div>
    </div>
  );
}

export function useSettingsLabel(): string {
  const access = useContext(Access);
  const path = usePathname();
  return (access && configGroupsFor(access, path).flatMap((group) => group.items).find((item) => item.current)?.label) || "Settings";
}
