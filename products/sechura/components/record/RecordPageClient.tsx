"use client";

import { useRouter } from "next/navigation";
import type { RecordCardData } from "@/lib/ui/record-card";
import { tracked } from "@/lib/ui/in-flight";
import { useLive } from "@/lib/ui/live";
import { createRecordAction, moveStageAction, saveCellAction, setArchivedAction } from "@/app/(work)/actions";
import { duplicateItemAction } from "@/app/(work)/table-actions";
import { RecordCard, type RecordCardApi } from "./RecordCard";
import { useCardSlots } from "./CardExtras";

// As on the board: leaving the page while one of these is on its way asks first.
const api: RecordCardApi = { saveCell: tracked(saveCellAction), moveStage: tracked(moveStageAction), setArchived: tracked(setArchivedAction), createRecord: tracked(createRecordAction),
  duplicate: tracked(duplicateItemAction) as RecordCardApi["duplicate"] };

export function RecordPageClient({ data }: { data: RecordCardData }) {
  const router = useRouter();
  const { slots, refresh } = useCardSlots(data);
  const id = data.record.id;
  useLive({
    onChange: (changes) => { if (changes.some((c) => c.id === id)) { router.refresh(); refresh(); } },
    onRevoked: (ids) => { if (ids.includes(id)) router.refresh(); },
    onReload: () => { router.refresh(); refresh(); },
  }, [id]);
  // What the viewer may do changes when it is archived or restored, so the page reads the card again.
  return <RecordCard data={data} slots={slots} onLayout={() => router.refresh()} onReread={() => router.refresh()} onChange={(row) => { refresh(); if (!!row.archivedAt !== !!data.record.archivedAt) router.refresh(); }} api={{ ...api, opened: (row) => router.push(`/records/${row.id}`) }} />;
}
