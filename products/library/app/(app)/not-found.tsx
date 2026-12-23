import { NotFoundBody } from "@/components/shell/NotFoundBody";

/**
 * For a notFound() inside the shell. An address no route matches gets app/not-found.tsx, which draws the
 * shell itself.
 */
export default function NotFound() {
  return (
    <div className="lib-page lib-not-found">
      <NotFoundBody member />
    </div>
  );
}
