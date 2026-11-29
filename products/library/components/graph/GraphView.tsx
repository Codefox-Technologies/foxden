"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { GraphCanvas, type Look, type Scene } from "./canvas";
import { OrbitCanvas } from "./orbit";

/**
 * The renderer (`canvas.ts`) as a React component: it mounts sigma once, hands it each new scene,
 * selection, cursor and moment, and reports what the reader points at. Everything else (what the scene
 * holds, what a click does) is the screen's. `orbit` draws the same scene in three dimensions (`orbit.ts`).
 */
export interface GraphViewProps {
  scene: Scene | null;
  look: Look;
  compact?: boolean;
  /** Draw it in three dimensions, turned in the hand, rather than as the flat map. Fixed for the view's life. */
  orbit?: boolean;
  selected?: string | null;
  /** Fly to the selection when it changes. */
  fly?: boolean;
  cursor?: string | null;
  /** The camera's zoom when a scene is first drawn (1 fits it all; less is closer), for a wide band. */
  ratio?: number;
  /** The first frame fits everything drawn, territories included, with a margin (home's and a space's constellation). */
  fitAll?: boolean;
  moment?: number;
  fresh?: number;
  /** Pixels of the view's right edge covered by a panel: a page flown to lands in the room that is left. */
  reserve?: number;
  onHover?: (key: string | null) => void;
  onClick?: (key: string) => void;
  onStageClick?: () => void;
  /** Called once the renderer is up, with it, for zoom buttons and tests. */
  onReady?: (canvas: GraphCanvas | OrbitCanvas) => void;
  className?: string;
  children?: ReactNode;
}

export function GraphView({ scene, look, compact, orbit, selected = null, fly, cursor = null, ratio, fitAll, moment = Infinity, fresh = 0, reserve = 0, onHover, onClick, onStageClick, onReady, className, children }: GraphViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<GraphCanvas | OrbitCanvas | null>(null);
  const handlers = useRef({ onHover, onClick, onStageClick });
  handlers.current = { onHover, onClick, onStageClick };

  useEffect(() => {
    if (!host.current) return;
    const options = {
      container: host.current,
      look,
      compact,
      onHover: (k: string | null) => handlers.current.onHover?.(k),
      onClick: (k: string) => handlers.current.onClick?.(k),
      onStageClick: () => handlers.current.onStageClick?.(),
    };
    const c = orbit ? new OrbitCanvas(options) : new GraphCanvas(options);
    canvas.current = c;
    void c.whenReady().then(() => onReady?.(c));
    return () => {
      c.kill();
      canvas.current = null;
    };
    // The look and size are the view's for its life; a new one is a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (scene) void canvas.current?.setScene(scene, { ratio, fitAll });
    // A ratio frames the first scene only (canvas.ts): after that the reader's own zoom stands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);
  useEffect(() => {
    // The card covers the right of the view on a desk and its foot on a phone: land the page clear of it.
    const desk = typeof window !== "undefined" && window.matchMedia("(min-width: 701px)").matches;
    const height = host.current?.clientHeight ?? 0;
    // In 3D the card is drawn at the cube itself, so the page lands in the middle of the room the panel leaves.
    const shift = fly && !compact ? (orbit ? { shiftX: reserve / 2 } : desk ? { shiftX: 170 + reserve / 2 } : { shiftY: height * 0.22 }) : {};
    void canvas.current?.select(selected, { fly, ...shift });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, fly, scene, compact, reserve]);
  useEffect(() => {
    void canvas.current?.setCursor(cursor);
  }, [cursor]);
  useEffect(() => {
    void canvas.current?.setMoment(moment, fresh);
  }, [moment, fresh]);

  return (
    <div className={className}>
      <div ref={host} className="lib-graph-canvas" />
      {children}
    </div>
  );
}
