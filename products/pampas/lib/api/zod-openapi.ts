import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  type RouteConfig as LibraryRouteConfig,
  type ZodOpenAPIMetadata,
} from "@asteasolutions/zod-to-openapi";
import { z, type ZodTypeAny } from "zod/v3";

/**
 * `@asteasolutions/zod-to-openapi` 7 is typed against the package root, `zod`. On zod 4 the root is the v4 API,
 * and this suite writes its schemas with the maintained v3 surface, "zod/v3". The generator reads a schema by its
 * `_def.typeName`, so it works on those at run time; what it cannot do is say so in types. This is the one place
 * that does: the `.openapi()` method on a v3 schema, and a registry whose signatures take v3 schemas.
 *
 * The same file sits in Corsac, Pampas and Culpeo, the three products that publish an OpenAPI document. It cannot
 * live in `packages/shared`, which does not depend on the generator.
 */
declare module "zod/v3" {
  interface ZodTypeDef {
    openapi?: { _internal?: unknown; metadata?: ZodOpenAPIMetadata };
  }
  interface ZodType<Output = any, Def extends ZodTypeDef = ZodTypeDef, Input = Output> {
    openapi<T extends ZodTypeAny>(this: T, metadata: Partial<ZodOpenAPIMetadata<z.input<T>>>): T;
    openapi<T extends ZodTypeAny>(this: T, refId: string, metadata?: Partial<ZodOpenAPIMetadata<z.input<T>>>): T;
  }
}

/** Gives every v3 schema its `.openapi()`. Call once, before a schema is described. */
export function extendV3ZodWithOpenApi(): void {
  extendZodWithOpenApi(z as unknown as Parameters<typeof extendZodWithOpenApi>[0]);
}

/** One media type's body: a v3 schema, or a literal OpenAPI schema object. */
export type MediaContent = Record<string, { schema: ZodTypeAny | Record<string, unknown> }>;
/** A request body, as `registerPath` takes it. */
export type RequestBody = { description?: string; required?: boolean; content: MediaContent };
/** One response, as `registerPath` takes it. */
export type ResponseConfig = { description: string; headers?: ZodTypeAny | Record<string, unknown>; content?: MediaContent };
/** A path, as `registerPath` takes it: the library's own shape, with v3 schemas where it asks for a schema. */
export type RouteConfig = Omit<LibraryRouteConfig, "request" | "responses"> & {
  request?: {
    params?: ZodTypeAny;
    query?: ZodTypeAny;
    cookies?: ZodTypeAny;
    headers?: ZodTypeAny | ZodTypeAny[];
    body?: RequestBody;
  };
  responses: Record<string | number, ResponseConfig | { $ref: string }>;
};

/** The library's registry, with the three calls that take a schema typed for v3 schemas. */
export type V3Registry = Omit<OpenAPIRegistry, "register" | "registerPath" | "registerWebhook"> & {
  /** Registers a component and gives back the schema it was handed. */
  register<T extends ZodTypeAny>(refId: string, schema: T): T;
  registerPath(route: RouteConfig): void;
  registerWebhook(webhook: RouteConfig): void;
};

/** A new registry. Hand its `definitions` to the library's generator as usual. */
export function v3Registry(): V3Registry {
  return new OpenAPIRegistry() as unknown as V3Registry;
}
