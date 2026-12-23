"use client";

import { useState } from "react";
import { Select } from "@/components/ui/Select";

export function ScopeSelect({ boards, value }: { boards: Array<{ key: string; name: string }>; value: string }) {
  const [board, setBoard] = useState(value);
  return (
    <>
      <input type="hidden" name="board" value={board} />
      <Select label="Where to search" value={board || "*"} onChange={(v) => setBoard(v === "*" ? "" : v)}
        options={[{ id: "*", label: "All boards" }, ...boards.map((b) => ({ id: b.key, label: b.name }))]} />
    </>
  );
}
