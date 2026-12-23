import type { MetadataRoute } from "next";
import { PRODUCT_NAME } from "@/lib/product";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/", name: PRODUCT_NAME, short_name: PRODUCT_NAME, start_url: "/",
    scope: "/", display: "standalone",
    icons: [192, 512].map((size) => ({ src: `/brand/sechura-${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
    shortcuts: [{ name: "Search", url: "/search" }, { name: "Dashboards", url: "/dashboards" }],
  };
}
