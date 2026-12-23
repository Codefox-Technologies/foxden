import { Page } from "../components/Page";
import { Table, TableSkeleton, TBody, Th, THead, Tr } from "@/packages/brand/react/Table";

export default function Loading() {
  return <Page title="Call lists" description="Work through a list one person at a time.">
    <Table caption="Your call lists"><THead><Tr><Th>List</Th><Th>People left</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
      <TBody><TableSkeleton rows={2} columns={3} label="Loading your call lists…" /></TBody></Table>
  </Page>;
}
