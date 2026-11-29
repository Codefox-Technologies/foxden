"use client";

import { Icon } from "./icons";
import { useLocale } from "./locale";
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./Popover";
import type { ThemePref } from "./theme";

const GLYPH = { system: "monitor", light: "sun", dark: "moon" } as const;

export interface ThemeMenuProps {
  /** The current choice. */
  value: ThemePref;
  /** Called with the choice the person picks. */
  onValueChange: (value: ThemePref) => void;
  /** Extra classes on the button, which is the rail's icon control (`fx-rail-icon-btn`). */
  className?: string;
}

/**
 * The rail's appearance control: one icon button showing the current choice,
 * and System, Light and Dark in a menu. It fits the rail's 72px icon column as
 * it fits the expanded rail, so a product's footer needs no second form of it
 * (a labelled select there wrapped to a letter a line when the rail collapsed).
 * The product keeps the preference; this only shows and changes it.
 */
export function ThemeMenu({ value, onValueChange, className }: ThemeMenuProps) {
  const m = useLocale().messages.rail;
  const names: Record<ThemePref, string> = { system: m.themeSystem, light: m.themeLight, dark: m.themeDark };
  const label = m.theme(names[value]);
  return (
    <Menu>
      <MenuTrigger className={className ? `fx-rail-icon-btn ${className}` : "fx-rail-icon-btn"} aria-label={label} title={label}>
        <Icon name={GLYPH[value]} size={16} />
      </MenuTrigger>
      <MenuContent side="top" align="start" aria-label={m.appearance}>
        <MenuRadioGroup value={value} onValueChange={(next) => onValueChange(next as ThemePref)}>
          {(["system", "light", "dark"] as const).map((choice) => (
            <MenuRadioItem key={choice} value={choice}>
              <Icon name={GLYPH[choice]} size={16} />
              <span>{names[choice]}</span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
