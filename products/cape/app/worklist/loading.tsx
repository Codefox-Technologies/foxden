import { Page } from "../components/Page";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Table, TableSkeleton, TBody, Th, THead, Tr } from "@/packages/brand/react/Table";

export default function Loading() {
  return <Page title="Follow-ups" description="Checking what is waiting…">
    <Skeleton height={40} width="min(420px, 100%)" />
    <Table caption="Loading follow-ups"><THead><Tr><Th>Caller</Th><Th>When</Th><Th>Taken by</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
      <TBody><TableSkeleton rows={4} columns={4} label="Loading follow-ups…" /></TBody></Table>
  </Page>;
}
