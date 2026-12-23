"use client";

import { Image as ImageIcon } from "lucide-react";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { CardSize, CoverFit } from "@/lib/core/views/types";
import { Segmented } from "@/packages/brand/react/Filter";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import "./gallery.css";

/** Each choice saves the view at once through the same path as Save view. */
export interface CardLook { coverField: string | null; fit: CoverFit; size?: CardSize }

export function CardSettings({ defs, look, onChange, busy }: { defs: ObjectTypeDef; look: CardLook; onChange: (next: CardLook) => void; busy?: boolean }) {
  const files = defs.fields.filter((f) => f.type === "file" && !f.archivedAt);
  return (
    <Popover>
      <PopoverTrigger className="fx-btn fx-btn-ghost fx-btn-sm" disabled={busy}><ImageIcon size={16} strokeWidth={1.75} aria-hidden />Cards</PopoverTrigger>
      <PopoverContent aria-label="Card settings" align="end">
        <div className="sx-card-settings">
          <div className="sx-card-settings-q">Cover image
            {files.length ? (
              <Segmented size="sm" label="Cover image" value={look.coverField ?? ""}
                options={[{ value: "", label: "None" }, ...files.map((f) => ({ value: f.key, label: f.name }))]}
                onValueChange={(v) => onChange({ ...look, coverField: v || null })} />
            ) : <p className="sx-card-settings-note">Add a files column to show covers.</p>}
          </div>
          {look.coverField && (
            <div className="sx-card-settings-q">Fit
              <Segmented size="sm" label="Fit" value={look.fit} options={[{ value: "crop", label: "Crop to fill" }, { value: "fit", label: "Show whole" }]}
                onValueChange={(v) => onChange({ ...look, fit: v as CoverFit })} />
            </div>
          )}
          {look.size && (
            <div className="sx-card-settings-q">Card size
              <Segmented size="sm" label="Card size" value={look.size} options={[{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }]}
                onValueChange={(v) => onChange({ ...look, size: v as CardSize })} />
            </div>
          )}
          {look.size && <p className="sx-card-settings-note">Cards show the first six fields ticked under Columns.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
