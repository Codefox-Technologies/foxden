import type { MetadataRoute } from "next";
import { suiteManifest } from "@/packages/brand/react/suite-head";
import { HEAD } from "@/lib/brand/head";

export default function manifest(): MetadataRoute.Manifest {
  return suiteManifest({ id: "library", canon: "v9", name: HEAD.name, shortName: "Vulpes", description: HEAD.description });
}
