/** What Sechura answers Fennec and Pampas, and what it asks Pampas. What it asks Fennec is `./fennec-sechura-messages.ts`. */
import type { z } from "zod/v4";
import * as f from "../contracts/fennec-sechura.ts";
import * as p from "../contracts/pampas-sechura.ts";
import type { SuiteMessage } from "./message.ts";

type M<A extends z.ZodType, B extends z.ZodType> = SuiteMessage<z.infer<A>, z.infer<B>>;

export const workOfCompany: M<typeof f.fennecWorkRequestSchema, typeof f.fennecWorkResponseSchema> = { name: "work.of_company", from: ["fennec"], perMinute: 600, ask: f.fennecWorkRequestSchema, answer: f.fennecWorkResponseSchema };
export const workOfDeal: M<typeof f.fennecDealWorkRequestSchema, typeof f.fennecDealWorkResponseSchema> = { name: "work.of_deal", from: ["fennec"], perMinute: 600, ask: f.fennecDealWorkRequestSchema, answer: f.fennecDealWorkResponseSchema };
export const workDelivered: M<typeof f.fennecDeliveredRequestSchema, typeof f.fennecDeliveredResponseSchema> = { name: "work.delivered", from: ["fennec"], perMinute: 600, ask: f.fennecDeliveredRequestSchema, answer: f.fennecDeliveredResponseSchema };
export const boardsRead: M<typeof p.pampasBoardsRequestSchema, typeof p.pampasBoardsResponseSchema> = { name: "board.list", from: ["pampas"], perMinute: 600, ask: p.pampasBoardsRequestSchema, answer: p.pampasBoardsResponseSchema };
export const boardRead: M<typeof p.pampasBoardRequestSchema, typeof p.pampasBoardResponseSchema> = { name: "board.read", from: ["pampas"], perMinute: 600, ask: p.pampasBoardRequestSchema, answer: p.pampasBoardResponseSchema };
export const recordMake: M<typeof p.pampasRecordRequestSchema, typeof p.pampasRecordResponseSchema> = { name: "record.make", from: ["pampas"], changes: true, perMinute: 600, ask: p.pampasRecordRequestSchema, answer: p.pampasRecordResponseSchema };
export const recordNote: M<typeof p.pampasRecordNoteRequestSchema, typeof p.pampasRecordNoteResponseSchema> = { name: "record.note", from: ["pampas"], changes: true, perMinute: 600, ask: p.pampasRecordNoteRequestSchema, answer: p.pampasRecordNoteResponseSchema };

export const boardForms: M<typeof p.sechuraFormsRequestSchema, typeof p.sechuraFormsResponseSchema> = { name: "board_form.list", from: ["sechura"], ask: p.sechuraFormsRequestSchema, answer: p.sechuraFormsResponseSchema };
export const boardFormMake: M<typeof p.sechuraMakeFormRequestSchema, typeof p.sechuraMakeFormResponseSchema> = { name: "board_form.make", from: ["sechura"], changes: true, ask: p.sechuraMakeFormRequestSchema, answer: p.sechuraMakeFormResponseSchema };
