"use client";

import { useCallback, useRef, useState } from "react";
import { endsAttempt, type AttemptAnswer } from "@/lib/studio/attempt";

const fresh = () => crypto.randomUUID();

/**
 * One ask's id, kept while its outcome is unknown (a timeout, a thrown action), so a second press finds
 * the first's draft instead of a second one made and billed. Any change to what is asked, or a definite
 * verdict on this id (`endsAttempt`), starts a new ask.
 */
export function useAttempt(): { attempt: string; renew: () => void; answered: (state: AttemptAnswer) => void } {
  const [attempt, setAttempt] = useState(fresh);
  const current = useRef(attempt);
  current.current = attempt;
  const renew = useCallback(() => setAttempt(fresh()), []);
  const answered = useCallback((state: AttemptAnswer) => {
    if (endsAttempt(state, current.current)) setAttempt(fresh());
  }, []);
  return { attempt, renew, answered };
}
