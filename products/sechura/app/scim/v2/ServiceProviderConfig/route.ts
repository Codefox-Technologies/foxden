import { scimStatic } from "@/lib/scim/http";
import { serviceProviderConfig } from "@/lib/scim/resources";

export const dynamic = "force-dynamic";

export const GET = scimStatic((base) => serviceProviderConfig(base));
