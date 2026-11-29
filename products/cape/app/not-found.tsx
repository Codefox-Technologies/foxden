import { NotFoundState } from "./components/States";

export const metadata = { title: "Not found" };

/** An address that names no Cape screen (mistyped, or an old link). Inside the shell, so the rail is still there. */
export default function NotFound() {
  return <main className="fx-page cape-page">
    <NotFoundState title="That page isn’t here" message="The address may be mistyped, or it pointed at something that has since been removed."
      back={{ href: "/console", label: "Back to the console" }} />
  </main>;
}
