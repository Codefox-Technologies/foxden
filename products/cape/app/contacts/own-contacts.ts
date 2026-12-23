"use client";

import { createContext, useContext } from "react";
import { contactHref } from "./ContactDialog";

/** With a client linked to Fennec the people are Fennec's: no menu row and no "Save as contact" here. */
export const OwnContacts = createContext(true);
export const useOwnContacts = () => useContext(OwnContacts);

export const useContactHref = () => {
  const own = useOwnContacts();
  return (id: string) => own ? contactHref(id) : null;
};
