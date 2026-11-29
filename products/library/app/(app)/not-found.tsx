import { NotFoundBody } from "@/components/shell/NotFoundBody";

/**
 * A page inside the signed-in shell that calls notFound() (a stale page, space or room id): the (app) layout already
 * draws the rail and the top bar, so this is the answer alone. An address no route matches gets app/not-found.tsx,
 * which draws the shell itself for a signed-in member.
 */
export default function NotFound() {
  return (
    <div className="lib-page lib-not-found">
      <NotFoundBody member />
    </div>
  );
}
