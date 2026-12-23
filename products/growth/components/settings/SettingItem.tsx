import type { ReactNode } from "react";
import "./settings.css";

/** Inside a `SettingsSection`, which is the card: one card level. */
export function SettingItem({ id, title, sub, aside, actions, children }: { /** Where a link to it lands. */ id?: string; title: ReactNode; sub?: ReactNode; aside?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <li id={id} className="growth-setting-item">
      <div className="growth-setting-item-head">
        <div className="growth-setting-item-text">
          <h3 className="growth-setting-item-title">{title}</h3>
          {sub != null ? <span className="growth-setting-item-sub" title={typeof sub === "string" ? sub : undefined}>{sub}</span> : null}
        </div>
        {aside != null || actions != null ? (
          <span className="growth-setting-item-end">
            {aside}
            {actions}
          </span>
        ) : null}
      </div>
      {children}
    </li>
  );
}

export function SettingItems({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="growth-setting-items" aria-label={label}>
      {children}
    </ul>
  );
}
