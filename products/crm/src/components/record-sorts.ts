/**
 * The Options menu's Sort, for a list whose rows carry the record's own
 * timestamps: the table's column sorts, then "Created" and "Last updated"
 * whether or not a column for them is showing. A sort you can only reach by
 * first switching a column on is a sort nobody finds. A list whose Created
 * column already sorts keeps its own word for it ("Received", "Added").
 */
export function withRecordSorts(sorts: readonly { key: string; label: string }[]): { key: string; label: string }[] {
  const have = new Set(sorts.map((s) => s.key));
  return [
    ...sorts,
    ...(have.has("createdAt") ? [] : [{ key: "createdAt", label: "Created" }]),
    ...(have.has("updatedAt") ? [] : [{ key: "updatedAt", label: "Last updated" }]),
  ];
}
