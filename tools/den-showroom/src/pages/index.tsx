import { ConversationKitPage } from "./conversation-kit";
import { OverviewPage } from "./overview";
import { TimeKitPage } from "./time-kit";
import { ChoosingPage } from "./choosing-kit";
import { ChartsKitPage } from "./charts-kit";
import { MarksKitPage } from "./marks-kit";
import type { ComponentType } from "react";
import type { DenProduct } from "../products";
import { ColourPage } from "./colour";
import { FormsPage } from "./forms";
import { FramePage } from "./frame";
import { IconsPage } from "./icons";
import { IdentityPage } from "./identity";
import { MarksPage } from "./marks";
import { PAGES as LIST, type PageMeta } from "./pages-list";
import { FeedbackKitPage } from "./feedback-kit";
import { FrameKitPage } from "./frame-kit";
import { NavigationPage } from "./navigation-kit";
import { ListsKitPage } from "./lists-kit";

import { TableKitPage } from "./table-kit";

import { LayoutsKitPage } from "./layouts-kit";
import { FilesKitPage } from "./files-kit";
import { DatesKitPage } from "./dates-kit";
import { MotionPage } from "./motion";

import { ControlsKitPage } from "./controls-kit";

import { ViewsKitPage } from "./views-kit";

import { PagesKitPage } from "./pages-kit";
import { ActionsKitPage } from "./actions-kit";
import { InstrumentsKitPage } from "./instruments-kit";
import { LongKitPage } from "./long-kit";
import { WritingKitPage } from "./writing-kit";
import { ThingsKitPage } from "./things-kit";
import { WorkKitPage } from "./work-kit";
import { BlocksKitPage } from "./blocks-kit";
// Release 2 areas that add a page, each between its own two lines, here, in BODIES below, in pages-list.ts,
// examples.tsx and documentation.tsx.
// journeys: start
import { FlowKitPage } from "./flow-kit";
// journeys: end
// social: start
// social: end
// feedback: start
import { ScoresKitPage } from "./scores-kit";
import { BriefKitPage } from "./brief-kit";
import { MomentsKitPage } from "./moments-kit";
// feedback: end

export type PageProps = { product: DenProduct; v9: boolean };
export type PageDef = PageMeta & { Page: ComponentType<PageProps> };

const BODIES: Record<string, ComponentType<PageProps>> = {
  "/overview": OverviewPage,
  "/identity": IdentityPage,
  "/frame": FramePage,
  "/colour": ColourPage,
  "/marks": MarksPage,
  "/forms": FormsPage,
  "/icons": IconsPage,
  "/frame-kit": FrameKitPage,
  "/marks-kit": MarksKitPage,
  "/feedback-kit": FeedbackKitPage,
  "/navigation": NavigationPage,
  "/table-kit": TableKitPage,
  "/lists-kit": ListsKitPage,
  "/choosing-kit": ChoosingPage,
  "/charts-kit": ChartsKitPage,
  "/layouts-kit": LayoutsKitPage,
  "/time-kit": TimeKitPage,
  "/files-kit": FilesKitPage,
  "/dates-kit": DatesKitPage,
  "/motion": MotionPage,
  "/controls-kit": ControlsKitPage,
  "/conversation-kit": ConversationKitPage,
  "/views-kit": ViewsKitPage,
  "/pages-kit": PagesKitPage,
  "/actions-kit": ActionsKitPage,
  "/instruments-kit": InstrumentsKitPage,
  "/long-kit": LongKitPage,
  "/writing-kit": WritingKitPage,
  "/things-kit": ThingsKitPage,
  "/work-kit": WorkKitPage,
  "/blocks-kit": BlocksKitPage,
  // journeys: start
  "/flow-kit": FlowKitPage,
  // journeys: end
  // social: start
  // social: end
  // feedback: start
  "/scores-kit": ScoresKitPage,
  "/brief-kit": BriefKitPage,
  "/moments-kit": MomentsKitPage,
  // feedback: end
};

export const PAGES: PageDef[] = [...LIST.filter(p => p.href === "/overview"), ...LIST.filter(p => p.href !== "/overview")].map((p) => ({ ...p, Page: BODIES[p.href]! }));
