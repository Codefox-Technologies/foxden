"use client";

import { createContext, useContext } from "react";
import { DEFAULT_WEEK_START, type WeekStart } from "@/lib/calendar-week";

/** A portal date picker only needs the first weekday, without the staff shell or its data. */
const WeekStartContext = createContext<WeekStart>(DEFAULT_WEEK_START);
export const WeekStartProvider = WeekStartContext.Provider;
export const useWeekStart = () => useContext(WeekStartContext);
