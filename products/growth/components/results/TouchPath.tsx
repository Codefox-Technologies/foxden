import { Icon } from "@/packages/brand/react/icons";
import { ServiceMark, type ServiceMarkId } from "@/packages/brand/react/ServiceMark";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { iconOfTouch, networkOfTouch, touchLabel, type TouchLike } from "@/lib/revenue/touch-words";

/**
 * Never colour alone. Under first or last touch the credited one is ringed; under linear none is, every
 * touch sharing alike. At most 12 marks are drawn.
 */
export interface PathTouch extends TouchLike {
  id: string | number;
  at: Date;
}

/** By its host. */
const HOSTS: ReadonlyArray<[RegExp, ServiceMarkId]> = [
  [/^linkedin$|(^|\.)linkedin\.com$|(^|\.)lnkd\.in$/, "linkedin"],
  [/^google$|(^|\.)google\.[a-z.]+$/, "google"],
  [/^facebook$|(^|\.)facebook\.com$|(^|\.)fb\.com$/, "facebook"],
  [/(^|\.)instagram\.com$/, "instagram"],
  [/(^|\.)(x|twitter)\.com$|(^|\.)t\.co$/, "x"],
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, "youtube"],
  [/(^|\.)reddit\.com$/, "reddit"],
];
export function serviceOfHost(host: string | null | undefined): ServiceMarkId | null {
  if (!host) return null;
  return HOSTS.find(([re]) => re.test(host.toLowerCase()))?.[1] ?? null;
}

export function TouchPath({ touches, credited, model, value, size = "sm", max = 12 }: { touches: readonly PathTouch[]; credited?: Array<string | number>; model?: "first" | "last" | "linear"; value?: string | null; size?: "sm" | "lg"; max?: number }) {
  const shown = touches.slice(0, max);
  const more = touches.length - shown.length;
  const ringed = new Set(credited ?? []);
  const sentence = `${touches.length === 1 ? "1 touch" : `${touches.length} touches`}: ${touches.map(touchLabel).join(", ")}${value ? `, then won, ${value}` : ""}`;
  return (
    <div className="growth-touch-path" data-size={size} role="img" aria-label={sentence}>
      <ol aria-hidden="true">
        {shown.map((t) => {
          const net = networkOfTouch(t);
          const service = net ? null : serviceOfHost(t.referrerHost || t.source);
          const isRinged = model !== "linear" && ringed.has(t.id);
          return (
            <li key={t.id} data-ringed={isRinged || undefined} data-model={model} title={touchLabel(t)}>
              {net ? <NetworkMark channel={net} size={size === "lg" ? "md" : "sm"} /> : service ? <ServiceMark service={service} size={size === "lg" ? 16 : 12} /> : <Icon name={iconOfTouch(t)} size={size === "lg" ? 16 : 12} />}
            </li>
          );
        })}
        {more > 0 ? <li className="growth-touch-path-more">{`${more} more`}</li> : null}
        {value ? <li className="growth-touch-path-value">{value}</li> : null}
      </ol>
    </div>
  );
}
