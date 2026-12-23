"use client";

import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/packages/brand/react/controls";

/**
 * Pressed with nobody picked it would open Check on no one, so it waits, disabled and saying why. The
 * server answers the same press without script.
 */
export function PickCheckButton({ initial }: { initial: number }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [count, setCount] = useState(initial);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const read = () => setCount(form.querySelectorAll('input[name="contact_id"]:checked').length);
    read();
    form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, []);
  return (
    <span className="growth-pick-go">
      <span id="growth-pick-count" className="growth-muted" aria-live="polite">
        {count === 0 ? "Pick someone first." : null}
      </span>
      <button ref={ref} type="submit" name="stage" value="check" className={buttonClass({ variant: "primary" })} disabled={count === 0} aria-describedby="growth-pick-count">
        {count > 1 ? `Check these ${count} people` : count === 1 ? "Check this person" : "Check these people"}
      </button>
    </span>
  );
}
