import { formatBytes, initialsOf } from "@codefox/shared/format/index.ts";
import { shownValue, type PortalFieldMeta, type PortalFile } from "@/lib/portal/format";
import { When } from "./when";

/** The nine palette keys a stage or choice may wear (app/colours.css); anything else draws grey. */
const KEYS = new Set(["grey", "clay", "sand", "moss", "teal", "sky", "indigo", "plum", "rose"]);
export const tone = (colour: string | null | undefined) => `px-c-${colour && KEYS.has(colour) ? colour : "grey"}`;

export function StageChip({ label, colour, large = false }: { label: string; colour: string; large?: boolean }) {
  return <span className={`px-chip px-chip-stage ${tone(colour)}${large ? " px-chip-lg" : ""}`}><span>{label}</span></span>;
}

export function Avatar({ name, large = false, client = false }: { name: string; large?: boolean; client?: boolean }) {
  return <span aria-hidden="true" className={`px-avatar${large ? " px-avatar-lg" : ""}${client ? " px-avatar-client" : ""}`}>{initialsOf(name) || "?"}</span>;
}

/** Where a file the portal may serve is fetched (lib/portal/views.ts portalFile decides; this only names it). */
export const fileHref = (id: string, inline = false) => `/portal/files/${id}${inline ? "?inline=1" : ""}`;
const RASTER = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export function FileTiles({ files }: { files: PortalFile[] }) {
  return (
    <div className="px-files">
      {files.map((f) => {
        const ext = f.name.includes(".") ? f.name.slice(f.name.lastIndexOf(".") + 1, f.name.lastIndexOf(".") + 5) : "file";
        return (
          <a key={f.id} className="px-file" href={fileHref(f.id)} download={f.name}>
            <span className="px-file-icon">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {f.contentType && RASTER.has(f.contentType) ? <img src={fileHref(f.id, true)} alt="" loading="lazy" /> : ext}
            </span>
            <span className="px-file-text">
              <b>{f.name}</b>
              <span>{f.sizeBytes ? formatBytes(f.sizeBytes) : "Download"}</span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

export function Value({ field, value, compact = false, inline = false }: { field: PortalFieldMeta; value: unknown; compact?: boolean; inline?: boolean }) {
  const s = shownValue(field, value);
  switch (s.kind) {
    case "empty": return <span className="px-empty">{compact ? "" : "None yet"}</span>;
    case "text":
      if (field.type === "percent" && typeof value === "number" && !inline) return <Progress value={value} mini={compact} />;
      return <span className={s.multiline && !compact ? "px-multiline" : undefined}>{compact && s.text.length > 90 ? `${s.text.slice(0, 90)}…` : s.text}</span>;
    case "url": return <a href={s.href} target="_blank" rel="noopener noreferrer nofollow">{s.text}</a>;
    case "date": return <When iso={s.iso} withTime={s.withTime} end={s.end} />;
    case "stage": return <StageChip label={s.label} colour={s.colour} />;
    case "chips": return <span className="px-chips">{s.chips.map((c, i) => <span key={i} className={`px-chip ${tone(c.colour)}`}><span>{c.label}</span></span>)}</span>;
    case "people":
      return <span className="px-people">{s.people.map((p, i) => <span key={`${p.id}-${i}`} className="px-person"><Avatar name={p.name} />{p.name}</span>)}</span>;
    case "files": return compact ? <span>{s.files.length === 1 ? "1 file" : `${s.files.length} files`}</span> : <FileTiles files={s.files} />;
    case "bool": return <span className="px-check">{s.value ? "✓ Yes" : <span className="px-empty">No</span>}</span>;
    case "rating": return <span className="px-stars" aria-label={`${s.value} of ${s.max}`}>{"★".repeat(s.value)}<span className="px-empty">{"★".repeat(Math.max(0, s.max - s.value))}</span></span>;
  }
}

export function Progress({ value, mini = false }: { value: number; mini?: boolean }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <span className={`px-progress${mini ? " px-progress-mini" : ""}`} role="img" aria-label={`${Math.round(value)}%`}>
      <span className="px-progress-track"><span className="px-progress-fill" style={{ width: `${v}%` }} /></span>
      <b>{Math.round(value)}%</b>
    </span>
  );
}
