import { formatDisplayText } from "./text-utils.js";

// 問題文・解説の表（改訂21）
// Tables in a question or an explanation (revision 21).
//
// A table is written inside the text as Markdown, one row per line:
//
//   | 嚢胞 | 何から | なぜ |
//   |---|---|---|
//   | 含歯性嚢胞 | 【a】 | 発育性 |
//
// - Two or more lines in a row that start and end with "|" are one table.
//   A single such line stays text.
// - The first line is the header row.
// - A second line of only "-", ":", "|" and spaces is the line under the
//   header and is not shown. A table without it is still a table.
// - The cells are what lies between the "|", without the spaces around them.
// - The text before, between and after the tables is shown as text.
//
// Rows with fewer cells than the header are shown with empty cells; the bulk
// import warns about them (tableCellCountProblems). A blank 【a】 may be in a
// cell; it counts like any other blank of the question.

// One line of a table: "|" at both ends, after the spaces around the line.
export function isTableLine(line) {
  const text = String(line ?? "").trim();
  return text.length >= 2 && text.startsWith("|") && text.endsWith("|");
}

// The line under the header: |---|:---:|, with at least one "-".
export function isTableSeparatorLine(line) {
  const text = String(line ?? "").trim();
  return isTableLine(text) && /^[|:\-\s]+$/.test(text) && text.includes("-");
}

export function splitTableCells(line) {
  return String(line ?? "").trim().slice(1, -1).split("|").map(cell => cell.trim());
}

function readTable(lines) {
  const hasSeparator = lines.length > 1 && isTableSeparatorLine(lines[1]);
  const bodyLines = lines.slice(hasSeparator ? 2 : 1);
  const header = splitTableCells(lines[0]);
  const rows = bodyLines.map(splitTableCells);
  return {
    type: "table",
    header,
    rows,
    hasSeparator,
    bodyLines: bodyLines.map(line => line.trim()),
    columnCount: Math.max(header.length, ...rows.map(row => row.length))
  };
}

// The text in its parts, in order: [{ type: "text", text }, { type: "table",
// header, rows, hasSeparator, bodyLines, columnCount }]. Text without a table
// is one text part (or none when it is empty).
export function splitTextIntoBlocks(value) {
  const lines = formatDisplayText(value).split(/\r\n|\r|\n/);
  const blocks = [];
  let textLines = [];
  const flushText = () => {
    if (textLines.length) blocks.push({ type: "text", text: textLines.join("\n") });
    textLines = [];
  };
  let index = 0;
  while (index < lines.length) {
    if (isTableLine(lines[index]) && isTableLine(lines[index + 1])) {
      let end = index + 2;
      while (end < lines.length && isTableLine(lines[end])) end += 1;
      flushText();
      blocks.push(readTable(lines.slice(index, end)));
      index = end;
      continue;
    }
    textLines.push(lines[index]);
    index += 1;
  }
  flushText();
  return blocks.filter(block => block.type === "table" || block.text !== "");
}

export function textHasTable(value) {
  const lines = formatDisplayText(value).split(/\r\n|\r|\n/);
  return lines.some((line, index) => isTableLine(line) && isTableLine(lines[index + 1]));
}

// The text parts as they are shown around the tables: the empty lines next
// to a table are left out (the table has its own space above and below).
export function displayBlocks(value) {
  const blocks = splitTextIntoBlocks(value);
  return blocks
    .map((block, index) => {
      if (block.type !== "text") return block;
      let text = block.text;
      if (blocks[index - 1]?.type === "table") text = text.replace(/^(?:[^\S\n]*\n)+/, "");
      if (blocks[index + 1]?.type === "table") text = text.replace(/(?:\n[^\S\n]*)+$/, "");
      return { type: "text", text };
    })
    .filter(block => block.type === "table" || block.text.trim() !== "");
}

// The rows whose number of cells is not the header's: [{ table, row, line,
// cells, expected }], with the table and the row counted from 1 (the row
// below the header is row 1).
export function tableCellCountProblems(value) {
  const problems = [];
  let tableNo = 0;
  for (const block of splitTextIntoBlocks(value)) {
    if (block.type !== "table") continue;
    tableNo += 1;
    const expected = block.header.length;
    block.rows.forEach((cells, index) => {
      if (cells.length === expected) return;
      problems.push({ table: tableNo, row: index + 1, line: block.bodyLines[index], cells: cells.length, expected });
    });
  }
  return problems;
}

// The bulk import's warnings for a field ("question", "explanation").
export function tableCellCountWarnings(value, { field, rowNo } = {}) {
  const problems = tableCellCountProblems(value);
  if (!problems.length) return [];
  const tables = splitTextIntoBlocks(value).filter(block => block.type === "table").length;
  const row = rowNo ? `行${rowNo}: ` : "";
  return problems.map(problem => {
    const which = tables > 1 ? `${problem.table}つ目の表` : "表";
    const line = problem.line.length > 40 ? `${problem.line.slice(0, 40)}…` : problem.line;
    const shown = problem.cells < problem.expected
      ? "足りないセルは空のまま表示されます。"
      : "多いセルは見出しのない列に表示されます。";
    return `${row}${field} の${which}の${problem.row}行目（見出しを除く）「${line}」は、セルが${problem.cells}つで、見出しの行（${problem.expected}つ）と数が違います。${shown}`;
  });
}
