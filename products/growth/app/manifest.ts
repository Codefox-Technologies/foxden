import type { MetadataRoute } from "next";
import { suiteManifest } from "@/packages/brand/react/suite-head";
import { HEAD } from "@/lib/brand/head";

export default function manifest(): MetadataRoute.Manifest {
  return suiteManifest({ id: "growth", canon: "v9", name: HEAD.fullName, shortName: HEAD.name, description: HEAD.description });
}
