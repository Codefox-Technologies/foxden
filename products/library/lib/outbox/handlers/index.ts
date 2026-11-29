/**
 * Every module the delivery lane runs (../worker.ts): each exports the kinds it delivers and its periodic
 * tasks, and fills its own file. A kind is declared once, by one module.
 */
import type { DeliveryHandlers } from "../jobs";
import * as brain from "./brain";
import * as corsac from "./corsac";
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

export const HANDLERS: readonly DeliveryHandlers[] = [email, render, fennec, corsac, rooms, gate, notices, proposals, people, brain, suiteEvents, slack];
