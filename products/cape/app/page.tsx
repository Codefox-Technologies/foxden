import { redirect } from "next/navigation";

// The console is the app (requirePageUser bounces logged-out visitors on to
// /login); nothing renders at the bare root. This replaced the scaffold's
// "nothing is wired to a phone network yet" placeholder, which production
// served at calls.codefox.ai on its first day — Pampas' fix, Cape's route.
export default function Home() {
  redirect("/console");
}
