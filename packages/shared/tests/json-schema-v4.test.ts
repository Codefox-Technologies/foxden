import { describe, expect, it } from "vitest";
import { z as z3 } from "zod/v3";
import { z as z4 } from "zod/v4";
import { bodyProperties, isOptional, toJsonSchema } from "../src/mcp/json-schema.ts";

/**
 * A tool's parameters are a contract with every connected client (mcp/contract.ts), so moving a product's schemas
 * from zod 3 to `zod/v4` must not move a byte of the JSON Schema they emit. Each case writes the same schema in
 * both and holds the output equal; a construct the converter reads for one and not the other fails here.
 */
const cases: Array<[string, () => unknown, () => unknown]> = [
  ["string", () => z3.string(), () => z4.string()],
  ["string min/max", () => z3.string().min(2).max(9), () => z4.string().min(2).max(9)],
  ["string regex", () => z3.string().regex(/^idn_[a-z0-9]+$/), () => z4.string().regex(/^idn_[a-z0-9]+$/)],
  ["string email", () => z3.string().email(), () => z4.string().email()],
  ["string uuid", () => z3.string().uuid(), () => z4.string().uuid()],
  ["number", () => z3.number(), () => z4.number()],
  ["int with bounds", () => z3.number().int().min(1).max(50), () => z4.number().int().min(1).max(50)],
  ["exclusive bounds", () => z3.number().gt(0).lt(10), () => z4.number().gt(0).lt(10)],
  ["boolean", () => z3.boolean(), () => z4.boolean()],
  ["literal", () => z3.literal("a"), () => z4.literal("a")],
  ["enum", () => z3.enum(["open", "won", "lost"]), () => z4.enum(["open", "won", "lost"])],
  ["array", () => z3.array(z3.string()), () => z4.array(z4.string())],
  ["array min/max", () => z3.array(z3.number()).min(1).max(5), () => z4.array(z4.number()).min(1).max(5)],
  ["object", () => z3.object({ a: z3.string(), b: z3.number().optional() }), () => z4.object({ a: z4.string(), b: z4.number().optional() })],
  ["strict object", () => z3.object({ a: z3.string() }).strict(), () => z4.strictObject({ a: z4.string() })],
  ["passthrough object", () => z3.object({ a: z3.string() }).passthrough(), () => z4.looseObject({ a: z4.string() })],
  ["union", () => z3.union([z3.string(), z3.number()]), () => z4.union([z4.string(), z4.number()])],
  ["discriminated union", () => z3.discriminatedUnion("k", [z3.object({ k: z3.literal("a"), x: z3.string() }), z3.object({ k: z3.literal("b") })]), () => z4.discriminatedUnion("k", [z4.object({ k: z4.literal("a"), x: z4.string() }), z4.object({ k: z4.literal("b") })])],
  ["nullable", () => z3.string().nullable(), () => z4.string().nullable()],
  ["optional nullable", () => z3.object({ a: z3.string().nullable().optional() }), () => z4.object({ a: z4.string().nullable().optional() })],
  ["default", () => z3.object({ a: z3.number().default(3) }), () => z4.object({ a: z4.number().default(3) })],
  ["describe", () => z3.object({ a: z3.string().describe("the a") }), () => z4.object({ a: z4.string().describe("the a") })],
  ["nested", () => z3.object({ rows: z3.array(z3.object({ id: z3.string().uuid(), tags: z3.array(z3.string()).max(8).optional() })).min(1) }).strict(), () => z4.strictObject({ rows: z4.array(z4.object({ id: z4.string().uuid(), tags: z4.array(z4.string()).max(8).optional() })).min(1) })],
];

describe("toJsonSchema: zod/v4 reads as zod 3 does", () => {
  for (const [name, v3, v4] of cases) {
    it(name, () => {
      expect(toJsonSchema(v4() as never)).toEqual(toJsonSchema(v3() as never));
    });
  }

  it("is not agreeing on nothing: the v4 output carries the constraints", () => {
    const nested = cases.find(([n]) => n === "nested")![2]();
    expect(toJsonSchema(nested as never)).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["rows"],
      properties: {
        rows: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string", format: "uuid" }, tags: { type: "array", maxItems: 8, items: { type: "string" } } },
          },
        },
      },
    });
    expect(toJsonSchema(z4.object({ a: z4.number().default(3) }) as never)).toEqual({ type: "object", properties: { a: { type: "number", default: 3 } } });
  });

  it("agrees on which properties may be left out", () => {
    const v3 = { req: z3.string(), opt: z3.string().optional(), def: z3.string().default("x"), nul: z3.string().nullable() };
    const v4 = { req: z4.string(), opt: z4.string().optional(), def: z4.string().default("x"), nul: z4.string().nullable() };
    for (const k of Object.keys(v3) as Array<keyof typeof v3>) {
      expect(isOptional(v4[k] as never), k).toBe(isOptional(v3[k] as never));
    }
    expect(isOptional(v4.opt as never) && isOptional(v4.def as never) && !isOptional(v4.req as never) && !isOptional(v4.nul as never)).toBe(true);
  });

  it("agrees on the properties of a body that is a union or sits behind a refinement", () => {
    const a3 = z3.object({ k: z3.literal("a"), x: z3.string(), y: z3.number() });
    const b3 = z3.object({ k: z3.literal("b"), x: z3.string() });
    const a4 = z4.object({ k: z4.literal("a"), x: z4.string(), y: z4.number() });
    const b4 = z4.object({ k: z4.literal("b"), x: z4.string() });
    expect(bodyProperties(z4.discriminatedUnion("k", [a4, b4]) as never)).toEqual(bodyProperties(z3.discriminatedUnion("k", [a3, b3]) as never));
    expect(bodyProperties(a4.refine(() => true) as never)).toEqual(bodyProperties(a3.refine(() => true) as never));
    expect(bodyProperties(z4.preprocess((v) => v, a4) as never)).toEqual(bodyProperties(z3.preprocess((v) => v, a3) as never));
  });
});
