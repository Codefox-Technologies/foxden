import type { Metadata } from "next";
import { RailShell } from "@/components/RailShell";

export const metadata: Metadata = { title: "Encrypted meetings" };

export default function SecretMetadata({ children }: { children: React.ReactNode }) {
  return <RailShell>{children}</RailShell>;
}
