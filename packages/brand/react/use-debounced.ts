"use client";

import { useEffect, useState } from "react";

/**
 * `value`, once it has held still for `ms`. The suite had no such hook, so
 * every search-as-you-type box hand-rolled a `setTimeout` inside its fetch
 * effect — Culpeo's command palette and knowledge search, and Pulse's deal
 * picker — each with its own cleanup to get right. Headless and
 * dependency-free beyond React, so any product (Pulse included) can take it.
 */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
