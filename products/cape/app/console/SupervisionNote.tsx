"use client";
import { Ear, Megaphone, MessageCircle } from "lucide-react";
import { supervisionWords, type SupervisionNotice } from "./supervision";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

/**
 * Stage 5e (founder decision D3): a team lead is monitoring this call — said in the meters' slot (a polite live region
 * after the phase pill), as a `role="note"`: never a second `role="status"` (the harness reads the first one as the pill)
 * and never an alert. One slim line, so the call keys never move.
 */
export default function SupervisionNote({ supervision }: { supervision: SupervisionNotice | null }) {
  if (!supervision) return null;
  const Icon = supervision.mode === "barge" ? Megaphone : supervision.mode === "whisper" && supervision.coachingMe ? MessageCircle : Ear;
  return <Alert role="note" live="off" size="sm" tone="info" icon={<Icon />} className={styles.slotSay} data-supervision={supervision.coachingMe ? "coaching" : supervision.mode}>
    {supervisionWords(supervision)}</Alert>;
}
