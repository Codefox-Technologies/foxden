import { redirect } from "next/navigation";

// The dashboard lives at /forms (requirePageUser bounces logged-out visitors
// on to /login), and respondents only ever arrive via /f, /r or /e links —
// nothing renders at the bare root. This replaced a Plan-2 placeholder that
// survived nine plans unseen because every flow lands past it.
export default function Home() {
  redirect("/forms");
}
