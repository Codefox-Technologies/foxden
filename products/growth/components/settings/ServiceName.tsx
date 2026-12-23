import type { ReactNode } from "react";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { hasServiceMark, ServiceMark } from "@/packages/brand/react/ServiceMark";
import "./settings.css";

/**
 * A kind with no logo keeps its words alone, or wears `fallback`, a plain mark of the same size, so the
 * names in a list share one left edge.
 */
export function ServiceName({ service, fallback, children }: { service: string; fallback?: IconName; children: ReactNode }) {
  if (!hasServiceMark(service) && !fallback) return children;
  return (
    <span className="growth-service-name">
      {hasServiceMark(service) ? <ServiceMark service={service} size={18} /> : <Icon name={fallback!} size={18} className="growth-service-fallback" />}
      <span>{children}</span>
    </span>
  );
}
