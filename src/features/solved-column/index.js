import {
  inspectTableHeader,
  isNonParticipantRow,
  isSummaryRow,
} from "../../atcoder/standings-dom.js";
import { el } from "../../shared/dom.js";

function syncFooterRowSolvedCell(row, scoreIndex) {
  if (row.querySelector('td[data-au-col="solved"]')) return;
  let visualCol = 0;
  for (const cell of row.children) {
    if (cell.tagName !== "TD" && cell.tagName !== "TH") continue;
    const span = cell.colSpan || 1;
    const end = visualCol + span - 1;
    if (visualCol <= scoreIndex && end > scoreIndex) {
      cell.dataset.auOrigColspan ||= String(span);
      cell.colSpan = Number(cell.dataset.auOrigColspan) + 1;
      return;
    }
    if (end === scoreIndex) {
      cell.insertAdjacentElement(
        "afterend",
        el("td", {
          className: "standings-result au-solved-cell",
          dataset: { auCol: "solved" },
          text: "-",
        })
      );
      return;
    }
    visualCol += span;
  }
}

function syncRowSolvedCell(row, scoreIndex) {
  if (isSummaryRow(row)) return syncFooterRowSolvedCell(row, scoreIndex);

  if (isNonParticipantRow(row)) {
    let idx = 0;
    for (const cell of row.children) {
      if (cell.tagName !== "TD") continue;
      if (++idx === 3) {
        cell.dataset.auOrigColspan ||= String(cell.colSpan || 1);
        const target = Number(cell.dataset.auOrigColspan) + 1;
        if (cell.colSpan !== target) cell.colSpan = target;
        return;
      }
    }
    return;
  }

  let scoreCell = null;
  let existingSolvedCell = null;
  let solvedCount = 0;
  let tdIdx = 0;
  for (const cell of row.children) {
    if (cell.tagName !== "TD") continue;
    if (cell.dataset.auCol === "solved") {
      existingSolvedCell = cell;
    } else {
      if (tdIdx === scoreIndex) scoreCell = cell;
      else if (tdIdx > scoreIndex) {
        const ac = cell.querySelector(".standings-ac");
        if (ac && (ac.textContent || "").trim().length > 0) solvedCount++;
      }
    }
    tdIdx++;
  }
  if (!scoreCell) return;

  const nextText = String(solvedCount);
  if (existingSolvedCell) {
    const span = existingSolvedCell.querySelector(".au-solved-num");
    if (span && span.textContent !== nextText) span.textContent = nextText;
    return;
  }

  scoreCell.insertAdjacentElement(
    "afterend",
    el(
      "td",
      { className: "standings-result au-solved-cell", dataset: { auCol: "solved" } },
      el(
        "p",
        { className: "au-result-line" },
        el("span", { className: "au-solved-num", text: nextText })
      )
    )
  );
}

export function syncSolvedColumn(table, tbody) {
  const info = inspectTableHeader(table);
  if (!info || info.scoreIndex === -1) return null;
  const { headerRow, scoreIndex, solvedHeaderEl, tasks } = info;

  let solvedColVisualIndex = scoreIndex + 1;
  if (!solvedHeaderEl) {
    const scoreTh = headerRow.children[scoreIndex];
    if (!scoreTh) return null;
    scoreTh.insertAdjacentElement(
      "afterend",
      el("th", {
        className: "no-break au-solved-th",
        dataset: { auCol: "solved" },
        title: "Number of accepted problems",
        text: "Solved",
      })
    );
  } else {
    solvedColVisualIndex = Array.prototype.indexOf.call(headerRow.children, solvedHeaderEl);
  }

  let totalCols = 0;
  for (const th of headerRow.children) totalCols += th.colSpan || 1;

  for (const row of tbody.children) {
    if (row.tagName === "TR" && !row.dataset.auUpsolve) syncRowSolvedCell(row, scoreIndex);
  }
  for (const row of table.querySelectorAll("tfoot tr")) {
    syncFooterRowSolvedCell(row, scoreIndex);
  }

  return { totalCols, scoreIndex, solvedColVisualIndex, tasks };
}
