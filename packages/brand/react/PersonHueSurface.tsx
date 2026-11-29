"use client";

import { useEffect, useLayoutEffect, useRef, type ComponentProps } from "react";
import { cx } from "./cx";
import { surfaceHues } from "./person-hues";

const useSurfaceLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * One surface for person colours (den canon v9, 7.9): on it no two people share a hue. Every
 * `Avatar` or `Person` drawn inside it with a `person` id joins it, wherever on the page it is drawn
 * and whichever component drew it, server or client. In the order they are drawn, each keeps their
 * stored hue unless someone earlier holds it or its near twin, then takes the first free one; the
 * same person drawn twice wears one hue. It resolves before paint and again whenever the faces
 * inside it change (a list filtered, a page of rows loaded).
 *
 * A product wraps the page's main area in one, so a page is a surface. It draws no box of its own
 * (`display: contents`). Without it each face wears its own stored hue, exactly as before.
 */
export function PersonHueSurface({ className, style, children, ...props }: ComponentProps<"div">) {
  const root = useRef<HTMLDivElement>(null);
  useSurfaceLayoutEffect(() => {
    const surface = root.current;
    if (!surface) return;
    const resolve = () => {
      const faces = Array.from(surface.querySelectorAll<HTMLElement>("[data-person]"));
      const hues = surfaceHues(faces.map((face) => ({ person: face.dataset.person!, stored: face.dataset.hueStored })));
      faces.forEach((face, i) => {
        if (face.dataset.hue !== hues[i]) face.dataset.hue = hues[i];
      });
    };
    resolve();
    // Its own writes change only data-hue, which it does not watch, so it never feeds itself.
    const watch = new MutationObserver(resolve);
    watch.observe(surface, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-person", "data-hue-stored"] });
    return () => watch.disconnect();
  }, []);
  return <div {...props} ref={root} className={cx("fx-person-surface", className)} style={{ display: "contents", ...style }}>{children}</div>;
}
