"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { buttonClass } from "@brand/react/controls";
import type { RecordCardItem } from "@/components/record-cards";
import styles from "./lead-deck.module.css";

/** One readable record in focus, with neighbouring records giving it depth. */
export function LeadDeck({ items }: { items: RecordCardItem[] }) {
  const [active, setActive] = useState(0);
  const [cardHeight, setCardHeight] = useState(365);
  const stage = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const current = items[active];
  const move = (step: number) => setActive((index) => Math.max(0, Math.min(items.length - 1, index + step)));

  useEffect(() => {
    const track = strip.current;
    const button = track?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!track || !button) return;
    const left = button.offsetLeft - track.offsetLeft;
    const target = left < track.scrollLeft ? left : left + button.offsetWidth > track.scrollLeft + track.clientWidth ? left + button.offsetWidth - track.clientWidth : track.scrollLeft;
    track.scrollTo({ left: target, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [active]);

  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    let distance = 0, last = 0;
    const wheel = (event: WheelEvent) => {
      // Horizontal trackpad gestures browse cards; vertical scrolling stays on the page.
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (performance.now() - last < 240) return;
      distance += event.deltaX;
      if (Math.abs(distance) < 40) return;
      const step = distance > 0 ? 1 : -1;
      setActive((index) => Math.max(0, Math.min(items.length - 1, index + step)));
      distance = 0;
      last = performance.now();
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [items.length]);

  useEffect(() => {
    const card = stage.current?.querySelector<HTMLElement>("[data-active=true]");
    if (!card) return;
    const measure = () => setCardHeight(card.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, [active]);

  const release = (event: PointerEvent) => {
    if (!pointer.current) return;
    const dx = event.clientX - pointer.current.x, dy = event.clientY - pointer.current.y;
    pointer.current = null;
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    swiped.current = true;
    move(dx < 0 ? 1 : -1);
  };
  if (!current) return null;

  return (
    <section className={styles.deck} aria-label="Lead cards" aria-roledescription="carousel" tabIndex={0}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement) return;
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") { event.preventDefault(); move(event.key === "ArrowRight" ? 1 : -1); }
        if (event.key === "Home" || event.key === "End") { event.preventDefault(); setActive(event.key === "Home" ? 0 : items.length - 1); }
      }}>
      <div className={styles.toolbar}>
        <div><strong>Focus on a lead</strong><p>Swipe or use the arrow keys to browse</p></div>
        <div className={styles.controls}>
          <button type="button" className={buttonClass({ size: "sm" })} aria-label="Previous lead" disabled={active === 0} onClick={() => move(-1)}><ArrowLeft size={16} /></button>
          <span className={styles.count}>{active + 1} / {items.length}</span>
          <button type="button" className={buttonClass({ size: "sm" })} aria-label="Next lead" disabled={active === items.length - 1} onClick={() => move(1)}><ArrowRight size={16} /></button>
        </div>
      </div>
      <div className={styles.stage} ref={stage} style={{ height: Math.max(420, cardHeight + 48) }}
        onPointerDown={(event) => { if (event.button !== 0) return; swiped.current = false; pointer.current = { x: event.clientX, y: event.clientY }; }}
        onPointerUp={release} onPointerCancel={() => { pointer.current = null; }}
        onClickCapture={(event) => { if (swiped.current) { event.preventDefault(); event.stopPropagation(); swiped.current = false; } }}>
        {items.slice(Math.max(0, active - 2), active + 3).map((item, local) => {
          const index = Math.max(0, active - 2) + local;
          const offset = index - active;
          const focused = offset === 0;
          return (
            <article key={item.id} className={`${styles.card} ${focused ? styles.focused : styles.preview}`}
              style={{ "--offset": offset, "--depth": Math.abs(offset), zIndex: 5 - Math.abs(offset) } as CSSProperties}
              aria-hidden={!focused} data-active={focused ? "true" : undefined}>
              <div className={styles.identity}>
                <Avatar name={item.title} image={item.image} size="xl" />
                <div><h2>{item.title}</h2>{item.subtitle && <p>{item.subtitle}</p>}</div>
              </div>
              {item.badges && <div className={styles.badges}>{item.badges}</div>}
              {item.facts && <dl className={styles.facts}>{item.facts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}
              {focused ? <Link href={item.href} className={`${buttonClass({ variant: "primary" })} ${styles.open}`}>Open lead <ArrowUpRight size={16} /></Link> :
                <button type="button" tabIndex={-1} className={styles.previewTarget} onClick={() => setActive(index)} title={`Show ${item.title}`} />}
            </article>
          );
        })}
      </div>
      <div className={styles.navigator}>
        <span role="status" aria-live="polite" className={styles.position}>{current.title} <span>· {active + 1} of {items.length} on this page</span></span>
        {items.length > 1 && <input type="range" min={0} max={items.length - 1} value={active} onChange={(event) => setActive(Number(event.target.value))} aria-label="Jump to lead" />}
      </div>
      <div ref={strip} className={styles.strip} role="group" aria-label="Choose a lead">
        {items.map((item, index) => <button type="button" key={item.id} data-index={index} aria-label={`Show ${item.title}`} aria-pressed={index === active} onClick={() => setActive(index)}>
          <Avatar name={item.title} image={item.image} size="sm" /><span>{item.title}</span>
        </button>)}
      </div>
    </section>
  );
}
