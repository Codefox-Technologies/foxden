"use client";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { FennecPersonView } from "./fennec-people";

const NOBODY: Record<string, FennecPersonView> = {};

/**
 * Keyed by lower-case address, asked after the screen has drawn. `on` is `/api/config`'s `fennecPeople`.
 * Nobody until the answer lands, or when it fails.
 */
export function useFennecPeople(emails: readonly string[], on: boolean): Record<string, FennecPersonView> {
  const key = on ? [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))].sort().join("\n") : "";
  const [answer, setAnswer] = useState<{ key: string; people: Record<string, FennecPersonView> }>({ key: "", people: NOBODY });
  useEffect(() => {
    if (!key) return;
    let live = true;
    void api.fennecPeople(key.split("\n")).then((people) => {
      if (live) setAnswer({ key, people });
    });
    return () => {
      live = false;
    };
  }, [key]);
  // An answer for other people is never shown for these.
  return answer.key === key ? answer.people : NOBODY;
}
