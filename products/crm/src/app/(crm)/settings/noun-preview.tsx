"use client";

import { useEffect, useRef, useState } from "react";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";

/** Read the way the save action reads them; blank keeps the record's own word. */
function typedNouns(form: FormData, saved: RecordNouns): RecordNouns {
  const noun = (name: string, fallback: readonly string[] | undefined) => {
    const singular = String(form.get(`${name}Singular`) ?? "").trim();
    const plural = String(form.get(`${name}Plural`) ?? "").trim();
    const article = String(form.get(`${name}Article`) ?? "").trim();
    if (!singular || !plural) return fallback;
    return article ? [singular, plural, article] : [singular, plural];
  };
  return {
    leadNoun: noun("lead", saved.leadNoun) ?? saved.leadNoun,
    opportunityNoun: noun("opportunity", saved.opportunityNoun),
    partnerNoun: noun("partner", saved.partnerNoun),
  };
}

export function NounPreview({ sample, saved }: { sample: string; saved: RecordNouns }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [nouns, setNouns] = useState(saved);
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const read = () => setNouns(typedNouns(new FormData(form), saved));
    form.addEventListener("input", read);
    form.addEventListener("change", read);
    return () => {
      form.removeEventListener("input", read);
      form.removeEventListener("change", read);
    };
  }, [saved]);
  return <span ref={ref}>{renameRecords(sample, nouns)}</span>;
}
