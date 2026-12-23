import { NotFoundState } from "./components/States";

export const metadata = { title: "Not found" };

export default function NotFound() {
  return <main className="fx-page cape-page">
    <NotFoundState title="That page isn’t here" message="The address may be mistyped, or it pointed at something that has since been removed."
      back={{ href: "/console", label: "Back to the Phone page" }} />
  </main>;
}
