import { ConversationKitPage } from "./conversation-kit";
import { OverviewPage } from "./overview";
import { TimeKitPage } from "./time-kit";
import { ChoosingPage } from "./choosing-kit";
import { ChartsKitPage } from "./charts-kit";
import { MarksKitPage } from "./marks-kit";
import type { ComponentType } from "react";
import type { DenProduct } from "../products";
import { ColourPage } from "./colour";
import { FiguresPage, TilesPage } from "./figures";
import { FormsPage } from "./forms";
import { FramePage } from "./frame";
import { HelpPage } from "./help";
import { IconsPage } from "./icons";
import { IdentityPage } from "./identity";
import { ChipsPage, KitPage, TablePage } from "./kit";
import { MachinePage } from "./machine";
import { MarksPage } from "./marks";
import { NowPage } from "./now";
import { PAGES as LIST, type PageMeta } from "./pages-list";
import { PeoplePage } from "./people";
import { ScreensPage } from "./screens";
import { FeedbackKitPage } from "./feedback-kit";
import { FrameKitPage } from "./frame-kit";
import { NavigationPage } from "./navigation-kit";
import { ListsKitPage } from "./lists-kit";

import { TableKitPage } from "./table-kit";

import { LayoutsKitPage } from "./layouts-kit";
import { FilesKitPage } from "./files-kit";
import { DatesKitPage } from "./dates-kit";
import { AcceptancePage } from "./acceptance";
import { MotionPage } from "./motion";

import { ControlsKitPage } from "./controls-kit";

import { ViewsKitPage } from "./views-kit";

import { PagesKitPage } from "./pages-kit";
import { ActionsKitPage } from "./actions-kit";
import { InstrumentsKitPage } from "./instruments-kit";
import { LongKitPage } from "./long-kit";
import { WritingKitPage } from "./writing-kit";
import { QualityPage } from "./quality";
import { ThingsKitPage } from "./things-kit";
import { WorkKitPage } from "./work-kit";

export type PageProps = { product: DenProduct; v9: boolean };
export type PageDef = PageMeta & { Page: ComponentType<PageProps> };

const BODIES: Record<string, ComponentType<PageProps>> = {
  "/overview": OverviewPage,
  "/identity": IdentityPage,
  "/frame": FramePage,
  "/colour": ColourPage,
  "/marks": MarksPage,
  "/figures": FiguresPage,
  "/tiles": TilesPage,
  "/chips": ChipsPage,
  "/table": TablePage,
  "/machine": MachinePage,
  "/now": NowPage,
  "/help": HelpPage,
  "/people": PeoplePage,
  "/kit": KitPage,
  "/forms": FormsPage,
  "/icons": IconsPage,
  "/screens": ScreensPage,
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
  "/acceptance": AcceptancePage,
  "/motion": MotionPage,
  "/controls-kit": ControlsKitPage,
  "/conversation-kit": ConversationKitPage,
  "/views-kit": ViewsKitPage,
  "/pages-kit": PagesKitPage,
  "/actions-kit": ActionsKitPage,
  "/instruments-kit": InstrumentsKitPage,
  "/long-kit": LongKitPage,
  "/writing-kit": WritingKitPage,
  "/quality": QualityPage,
  "/things-kit": ThingsKitPage,
  "/work-kit": WorkKitPage,
};

export const PAGES: PageDef[] = [...LIST.filter(p => p.href === "/overview"), ...LIST.filter(p => p.href !== "/overview")].map((p) => ({ ...p, Page: BODIES[p.href]! }));
