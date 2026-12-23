import { GoogleMark, MicrosoftMark } from "./icons";
import { SERVICE_MARKS, type ServiceMarkDrawing, type ServiceMarkId } from "./service-marks.data";

export type { ServiceMarkId } from "./service-marks.data";

/** True when the library draws this service's mark: for an id that comes from data. */
export const hasServiceMark = (service: string): service is ServiceMarkId => Object.hasOwn(SERVICE_MARKS, service);

export interface ServiceMarkProps {
  /** The service: a social network ("linkedin"), a mail service ("postmark") or a tool ("slack"). */
  service: ServiceMarkId;
  /** Rendered width and height in pixels; defaults to 16. */
  size?: number;
  /** The accessible name, where the mark stands with no words beside it; decorative without one. */
  label?: string;
  /** Additional classes on the mark. */
  className?: string;
}

/**
 * Another company's logo, beside its name, wherever a screen names a social network, a service or a tool: in its own
 * shape and colour, never recoloured, stretched or redrawn in a product. Decorative by default, because the words beside
 * it name the service; pass `label` where it stands alone. A service missing here is added to `service-marks.data.ts`.
 */
export function ServiceMark({ service, size = 16, label, className }: ServiceMarkProps) {
  const named = label ? { role: "img", "aria-label": label } : { "aria-hidden": true as const };
  if (service === "google" || service === "microsoft") {
    const Mark = service === "google" ? GoogleMark : MicrosoftMark;
    return label ? <span {...named} className={className} style={{ display: "inline-flex" }}><Mark size={size} /></span> : <Mark size={size} className={className} />;
  }
  const mark: ServiceMarkDrawing = SERVICE_MARKS[service];
  if (mark.image) return <img src={mark.image} alt={label ?? ""} width={size} height={size} className={className} />;
  const box = mark.box ?? 24;
  return (
    <svg {...named} className={className} width={size} height={size} viewBox={`0 0 ${box} ${box}`} focusable="false">
      {mark.shapes.map((shape, i) => (
        <path key={i} d={shape.d} fill={shape.fill ?? "currentColor"} fillRule={mark.evenOdd ? "evenodd" : undefined} />
      ))}
    </svg>
  );
}
