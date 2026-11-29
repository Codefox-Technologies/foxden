import { useLayoutEffect, useRef, useState } from "react";
import { readVar } from "./kit";

/** Reads custom properties off an element after each render where `key` changed: the browser's value, never a typed one. */
export function useVars<T extends HTMLElement>(names: readonly string[], key: string) {
  const ref = useRef<T>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A frame later, so the sheets for a newly worn product have applied.
    const id = requestAnimationFrame(() => setValues(Object.fromEntries(names.map((n) => [n, readVar(el, n)]))));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return [ref, values] as const;
}

/** A colour chip drawn from a token, labelled with its live value. */
export function Swatch({ token, label }: { token: string; label: string }) {
  const [ref, v] = useVars<HTMLDivElement>([token], token);
  return (
    <div className="sr-swatch" ref={ref}>
      <div style={{ background: `var(${token})` }} />
      <div>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <span className="sr-mono">{v[token] || "not set"}</span>
      </div>
    </div>
  );
}
