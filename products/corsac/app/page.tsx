import { redirect } from "next/navigation";

/** The dashboard is the app: its layout bounces signed-out visitors to /login. */
export default function Home() {
  redirect("/documents");
}
