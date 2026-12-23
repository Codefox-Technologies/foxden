import type { CSSProperties } from "react";

/**
 * Place it inside the connector (a positioned element): it draws nothing a screen reader reads, and
 * nothing under reduced motion.
 */
export interface FlowDotsProps {
  /** How far the dots travel, in px (20 by default). */
  length?: number;
  /** When the first dot sets off, in seconds, so neighbouring connectors do not move in step. */
  delay?: number;
  /** One trip's time in seconds (2.4 by default). */
  duration?: number;
}

export function FlowDots({ length = 20, delay = 0, duration = 2.4 }: FlowDotsProps) {
  const style = { "--growth-flow-len": `${length}px`, "--growth-flow-delay": `${delay}s`, "--growth-flow-time": `${duration}s` } as CSSProperties;
  return (
    <span className="growth-flow-dots" style={style} aria-hidden="true">
      <i className="growth-flow-dot" />
      <i className="growth-flow-dot" data-second="" />
    </span>
  );
}
