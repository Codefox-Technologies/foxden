"use client";

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr, TableSkeleton } from "@/packages/brand/react/Table";
import { Button, Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { boardFormsAction, makeBoardFormAction, type BoardFormsData } from "@/app/(work)/board-forms-actions";
import { usePeopleInAdmin } from "@/components/shell/WorkspaceContext";
import { noPlaceIn } from "@/lib/people/copy";
import { attempt } from "@/lib/ui/attempt";
import { AppAction, AppRecord } from "@/packages/brand/react/OtherApp";

/** Pampas answers as the person looking, so somebody with no place there is told so and shown no form. */
export function BoardForms({ board, boardName, canCreate, onClose }: { board: string; boardName: string; canCreate: boolean; onClose: () => void }) {
  const inAdmin = usePeopleInAdmin();
  const [data, setData] = useState<BoardFormsData>();
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  useEffect(() => {
    let live = true;
    void attempt(boardFormsAction(board)).then((r) => {
      if (!live) return;
      if (r.ok && r.data) setData(r.data);
      else setError(r.error || "Couldn't load the forms.");
    });
    return () => { live = false; };
  }, [board]);
  const make = async () => {
    setMaking(true);
    setError("");
    const r = await attempt(makeBoardFormAction(board));
    if (r.ok && r.data) return void window.location.assign(r.data.url);
    setMaking(false);
    setError(r.error || "Couldn't make the form.");
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="lg" aria-label="Forms">
        <DrawerHeader title="Forms" subtitle={`Forms whose responses become records on ${boardName}.`} />
        {error && <Alert tone="danger">{error}</Alert>}
        {data?.noAccess ? (
          <Alert tone="info">{noPlaceIn("Forms", inAdmin)}</Alert>
        ) : data && data.forms.length === 0 ? (
          <EmptyState moment={false} bare title="No form feeds this board yet"
            hint={canCreate ? "Make one and a question is drafted for each field. You finish and publish it in Forms." : "Someone who can add records to this board can make one."} />
        ) : !error || data ? (
          <Table caption="Forms that feed this board" stack>
            <THead><Tr><Th>Form</Th><Th>State</Th></Tr></THead>
            <TBody>
              {!data ? <TableSkeleton rows={2} columns={2} /> : data.forms.map((f) => (
                <Tr key={f.id}>
                  <Td><AppRecord app="pampas" size="sm" place={false} name={f.name} href={f.url} /></Td>
                  <Td><Chip tone={f.live ? "success" : "neutral"} size="sm">{f.live ? "Making records" : "Not live"}</Chip></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {canCreate && !data?.noAccess && <AppAction app="pampas" variant="primary" loading={making} onClick={make}>Make a form for this board</AppAction>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
