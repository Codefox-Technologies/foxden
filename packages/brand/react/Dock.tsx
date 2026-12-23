"use client";

import { useEffect, useRef } from "react";
import { placeName, placeOf } from "../../shared/src/apps/places";
import type { SuiteLink } from "../../shared/src/apps/registry";
import { useSuiteLinks } from "./AppSwitcher";
import { SUITE_HEADS } from "./suite-heads.data";
import { recordOpen, useRankedApps } from "./suite-recents";

/** The apps with a fox, in the order they are used. The machine pair (Pulse, Admin) draw none. */
const FOXES: readonly string[] = [
  "recall", "fennec", "corsac", "pampas", "communications", "cape", "library",
  "growth",
  "sechura",
];

/** How far a pointer's pull reaches, in px, and how large the nearest icon grows (1 = rest). */
const REACH = 110;
const PEAK = 1.6;
/** Apple's two spring knobs: critically damped (no overshoot), settling in about this many seconds. */
const RESPONSE = 0.22;
const DAMPING = 1;

/**
 * The suite's dock: the apps' foxes as a row of icons that swell toward the
 * pointer like macOS's, each a link to its product. Navigation only: a tile is
 * never a grant, and a product this box does not run is absent, not dead.
 *
 * Magnification is written straight to each item's `--s` from the pointer's
 * distance (no state, so no re-render per move) and only for a fine pointer;
 * touch and reduced-motion get the resting size, and focus swells the focused
 * icon alone. Rows come from `/api/suite-links` unless `links` is passed.
 */
export function Dock({ app, links: given }: {
  /** The product drawing the dock, as its suite id: its tile is the current one. */
  app: string;
  /** The tiles to draw; fetched from `/api/suite-links` when left out. */
  links?: readonly SuiteLink[];
}) {
  const fetched = useSuiteLinks(given === undefined);
  const links = given ?? fetched;
  const list = useRef<HTMLUListElement>(null);

  const rows = useRankedApps(
    FOXES.flatMap((id) => {
      const link = links.find((l) => l.id === id);
      return link ? [{ ...link, name: placeName(id, link.name), tagline: placeOf(id)?.line ?? link.tagline }] : [];
    }),
  );
  const items = () => Array.from(list.current?.querySelectorAll<HTMLElement>(".fx-dock-item") ?? []);

  // One spring per icon, always animating from its live value and velocity, so a pointer that
  // leaves and returns mid-settle is followed, never restarted.
  const spring = useRef({ target: [] as number[], value: [] as number[], velocity: [] as number[], frame: 0, last: 0 });
  useEffect(() => {
    const st = spring.current;
    const stiffness = (2 * Math.PI / RESPONSE) ** 2;
    const damping = 2 * Math.sqrt(stiffness) * DAMPING;
    const tick = (now: number) => {
      const dt = Math.min((now - st.last) / 1000, 1 / 30);
      st.last = now;
      let moving = false;
      items().forEach((el, i) => {
        const x = st.value[i] ?? 1;
        const v = st.velocity[i] ?? 0;
        const a = stiffness * ((st.target[i] ?? 1) - x) - damping * v;
        const nv = v + a * dt;
        const nx = x + nv * dt;
        st.value[i] = nx;
        st.velocity[i] = nv;
        el.style.setProperty("--s", nx.toFixed(4));
        if (Math.abs(nv) > 0.001 || Math.abs((st.target[i] ?? 1) - nx) > 0.001) moving = true;
      });
      st.frame = moving ? requestAnimationFrame(tick) : 0;
    };
    const wake = () => {
      if (st.frame) return;
      st.last = performance.now();
      st.frame = requestAnimationFrame(tick);
    };
    (spring.current as typeof st & { wake?: () => void }).wake = wake;
    return () => cancelAnimationFrame(st.frame);
  }, [rows.length]);
  const aim = (targets: (i: number, d: number) => number, event?: React.PointerEvent) => {
    const st = spring.current as typeof spring.current & { wake?: () => void };
    // On a short screen the dock stands on the side (dock.css): the pull then runs along y.
    const vertical = list.current ? getComputedStyle(list.current).flexDirection === "column" : false;
    items().forEach((el, i) => {
      const box = el.getBoundingClientRect();
      const d = event
        ? vertical
          ? Math.abs(event.clientY - (box.top + box.height / 2))
          : Math.abs(event.clientX - (box.left + box.width / 2))
        : Infinity;
      st.target[i] = targets(i, d);
    });
    st.wake?.();
  };
  const rest = () => aim(() => 1);
  const pull = (event: React.PointerEvent) => {
    if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    aim((_, d) => 1 + (PEAK - 1) * Math.exp(-((d / REACH) ** 2)), event);
  };
  if (rows.length === 0) return null;

  const launch = (event: React.MouseEvent<HTMLAnchorElement>) => {
    const el = event.currentTarget;
    recordOpen(el.dataset.app ?? "");
    el.removeAttribute("data-launch");
    void el.offsetWidth;
    el.setAttribute("data-launch", "");
  };

  return (
    <nav className="fx-dock" aria-label="Foxden apps">
      <ul ref={list} className="fx-dock-tray" onPointerMove={pull} onPointerLeave={rest}>
        <li className="fx-dock-label" aria-hidden="true">Foxden apps</li>
        {rows.map((link) => (
          <li key={link.id} className="fx-dock-slot">
            <a
              className="fx-dock-item"
              data-app={link.id}
              href={link.current ? "#" : link.href}
              {...(link.current ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              aria-current={link.current ? "page" : undefined}
              aria-label={`${link.name}, ${link.tagline}${link.current ? "" : " (opens in a new tab)"}`}
              style={{ ["--dock-color" as string]: link.color }}
              onClick={link.current ? (e) => e.preventDefault() : launch}
              onAnimationEnd={(e) => e.currentTarget.removeAttribute("data-launch")}
            >
              <img src={SUITE_HEADS[link.id]} alt="" draggable={false} />
              <span className="fx-dock-tip" aria-hidden="true"><strong>{link.name}</strong><em>{link.tagline}</em>{link.current ? null : <small>Opens in a new tab</small>}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
