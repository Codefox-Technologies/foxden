/**
 * Every cell is its text. just-bash's own readers (`xan`, `yq -p csv`) guess at numbers, so `0044` comes out
 * as `44`.
 */

/** The delimiter is the one its first line uses most, of comma, semicolon and tab. */
export function parseCsv(source, delimiter) {
  const text = source.replace(/^\uFEFF/, "");
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const by = delimiter ?? [",", ";", "\t"].reduce((best, d) => (first.split(d).length > first.split(best).length ? d : best));
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === by) endCell();
    else if (c === "\n") endRow();
    else if (c !== "\r" || text[i + 1] !== "\n") cell += c;
  }
  if (quoted) throw new Error("the csv ends inside a quoted cell");
  if (cell !== "" || row.length) endRow();
  return rows;
}

/** A row with more cells than the header is a mistake, and is said. */
export function csvObjects(source, delimiter) {
  const [header = [], ...rows] = parseCsv(source, delimiter);
  const twice = header.find((name, i) => header.indexOf(name) !== i);
  if (twice !== undefined) throw new Error(`the csv has two columns called "${twice}"`);
  return rows.map((row, i) => {
    if (row.length > header.length) throw new Error(`row ${i + 2} of the csv has ${row.length} cells and the header ${header.length}`);
    return Object.fromEntries(header.map((name, at) => [name, row[at] ?? ""]));
  });
}

const cellOf = (value) => {
  const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
export function toCsv(value) {
  const rows = Array.isArray(value) ? value : [value];
  if (rows.every(Array.isArray)) return rows.map((row) => `${row.map(cellOf).join(",")}\n`).join("");
  if (rows.some((row) => typeof row !== "object" || row === null || Array.isArray(row))) throw new Error("a csv is made of a list of objects, or a list of lists");
  const header = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return [header, ...rows.map((row) => header.map((name) => row[name]))].map((row) => `${row.map(cellOf).join(",")}\n`).join("");
}
