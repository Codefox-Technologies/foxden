import { Loading, Skeleton } from "@brand/react/Skeleton";
import { Table, Td } from "@/components/ui";
import { PageHeadSkeleton } from "@/components/skeletons";

// The drill list's own shape (a title with its count line, the link to the
// other calls figure and Back to Overview, then the records in the page's own
// fixed-height table card), so a click on an Overview number shows the list it
// opens rather than the Overview's skeleton from (crm)/loading.tsx, and the
// card does not grow when the rows land (Corwin).
export default function OverviewDetailLoading() {
  return (
    <Loading>
      <div className="fit-view mx-auto w-full max-w-[1100px]">
        <PageHeadSkeleton composition="collection" title={160} description={260} below={150} actions={[134]} />
        <Table className="table-fixed" footer={<div className="flex h-9 items-center"><Skeleton width={160} height={12} /></div>}>
          <tbody>
            {Array.from({ length: 10 }, (_, i) => (
              <tr key={i}>
                <Td>
                  <div className="flex items-center gap-2.5">
                    <Skeleton width={28} height={28} pill style={{ flex: "none" }} />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton width={["40%", "55%", "32%"][i % 3]} height={14} />
                      <Skeleton width={["60%", "45%", "70%"][i % 3]} height={10} />
                    </div>
                  </div>
                </Td>
                <Td className="fx-num w-[30%]">
                  <Skeleton width={96} height={12} style={{ marginLeft: "auto" }} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Loading>
  );
}
