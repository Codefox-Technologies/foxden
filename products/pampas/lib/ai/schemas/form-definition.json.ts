/**
 * Deliberately narrower than the portable Pampas definition. Generation does
 * not accept styling, logic, variables, hidden fields, or other executable
 * configuration from a prose prompt.
 */
export const GENERATION_JSON_SCHEMA = {
  name: "form_definition",
  schema: {
    type: "object",
    properties: {
      schemaVersion: { type: "integer", enum: [1] },
      pages: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
            title: { type: "string" },
          },
          required: ["id"],
          additionalProperties: false,
        },
      },
      fields: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
            key: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
            type: {
              type: "string",
              enum: [
                "short_text", "long_text", "email", "phone", "url", "number",
                "select", "multi_select", "yes_no", "picture_choice", "date",
                "rating", "opinion_scale", "ranking", "matrix", "address",
                "signature", "file_upload", "statement", "section",
              ],
            },
            label: { type: "string" },
            hint: { type: "string" },
            pageId: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
            required: { type: "boolean" },
            options: { type: "array", minItems: 1, items: { $ref: "#/$defs/item" } },
            scale: {
              type: "object",
              properties: {
                min: { type: "integer" },
                max: { type: "integer" },
                minLabel: { type: "string" },
                maxLabel: { type: "string" },
              },
              required: ["min", "max"],
              additionalProperties: false,
            },
            rows: { type: "array", minItems: 1, items: { $ref: "#/$defs/item" } },
            columns: { type: "array", minItems: 1, items: { $ref: "#/$defs/item" } },
          },
          required: ["id", "key", "type", "label", "pageId"],
          additionalProperties: false,
        },
      },
      screens: {
        type: "object",
        properties: {
          thankYou: {
            type: "object",
            properties: {
              title: { type: "string" },
              message: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        required: ["thankYou"],
        additionalProperties: false,
      },
    },
    required: ["pages", "fields", "screens"],
    additionalProperties: false,
    $defs: {
      item: {
        type: "object",
        properties: {
          id: { type: "string", pattern: "^[A-Za-z0-9_-]+$" },
          label: { type: "string" },
        },
        required: ["id", "label"],
        additionalProperties: false,
      },
    },
  },
} as const;
