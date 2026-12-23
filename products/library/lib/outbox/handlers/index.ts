/**
 * A kind is declared once, by one module. The brain has a lane of its own: one of its runs can wait
 * minutes for a model, and a visitor's code must never wait behind it.
 */
import type { DeliveryHandlers } from "../jobs";
import * as brain from "./brain";
import * as corsac from "./corsac";
import * as door from "./door";
import * as email from "./email";
import * as fennec from "./fennec";
import * as gate from "./gate";
import * as notices from "./notices";
import * as people from "./people";
import * as proposals from "./proposals";
import * as render from "./render";
import * as rooms from "./rooms";
import * as slack from "./slack";
import * as suiteEvents from "./suite-events";

export const HANDLERS: readonly DeliveryHandlers[] = [email, door, render, fennec, corsac, rooms, gate, notices, proposals, people, brain, suiteEvents, slack];
export const LANES: readonly (readonly DeliveryHandlers[])[] = [HANDLERS.filter((m) => m !== brain), [brain]];
