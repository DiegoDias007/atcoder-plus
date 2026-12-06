import {
  inspectTableHeader,
  isNonParticipantRow,
  isSummaryRow,
} from "../../atcoder/standings-dom.js";

function syncFooterRowSolvedCell(row, scoreIndex) {
  if (row.querySelector('td[data-au-col="solved"]')) return;

  const cells = Array.from(row.children).filter((el) => el.tagName === "TD" || el.tagName === "TH");
  let visualCol = 0;
  for (const cell of cells) {
    const span = cell.colSpan || 1;
    const start = visualCol;
    const end = visualCol + span - 1;

    // If this cell spans across the Score column into the task columns, widen its colspan by 1
    if (start <= scoreIndex && end > scoreIndex) {
      if (!cell.dataset.auOrigColspan) {
        cell.dataset.auOrigColspan = String(span);
      }
      cell.colSpan = Number(cell.dataset.auOrigColspan) + 1;
      return;
    }

    // If this cell ends right at the Score column, insert an empty Solved cell after it
    if (end === scoreIndex) {
      const td = document.createElement("td");
      td.className = "standings-result au-solved-cell";
      td.dataset.auCol = "solved";
      td.textContent = "-";
      cell.insertAdjacentElement("afterend", td);
      return;
    }

    visualCol += span;
  }
}

function syncRowSolvedCell(row, scoreIndex) {
  if (isSummaryRow(row)) {
    syncFooterRowSolvedCell(row, scoreIndex);
    return;
  }

  const cells = Array.from(row.children).filter((el) => el.tagName === "TD");
  if (cells.length === 0) return;

  // Non-participant favorite row: Rank | User | <td colspan="N">-</td>
  if (isNonParticipantRow(row)) {
    const spanCell = cells[2];
    if (!spanCell.dataset.auOrigColspan) {
      spanCell.dataset.auOrigColspan = String(spanCell.colSpan || 1);
    }
    const targetSpan = Number(spanCell.dataset.auOrigColspan) + 1;
    if (spanCell.colSpan !== targetSpan) {
      spanCell.colSpan = targetSpan;
    }
    return;
  }

  // Normal participant row
  const existingSolvedCell = row.querySelector('td[data-au-col="solved"]');
  const scoreCell = cells[scoreIndex];
  if (!scoreCell) return;

  let solvedCount = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (i <= scoreIndex || cell.dataset.auCol === "solved") continue;
    const acSpan = cell.querySelector(".standings-ac");
    if (acSpan && (acSpan.textContent || "").trim().length > 0) {
      solvedCount++;
    }
  }

  if (existingSolvedCell) {
    const span = existingSolvedCell.querySelector(".au-solved-num");
    const nextText = String(solvedCount);
    if (span && span.textContent !== nextText) {
      span.textContent = nextText;
    }
    return;
  }

  const td = document.createElement("td");
  td.className = "standings-result au-solved-cell";
  td.dataset.auCol = "solved";
  const p = document.createElement("p");
  p.className = "au-result-line";
  const span = document.createElement("span");
  span.className = "au-solved-num";
  span.textContent = String(solvedCount);
  p.appendChild(span);
  td.appendChild(p);
  scoreCell.insertAdjacentElement("afterend", td);
}

/**
 * Ensure the "Solved" column exists right next to "Score" in <thead>,
 * every native row in <tbody>, and any summary rows in <tfoot>.
 */
export function syncSolvedColumn(table, tbody) {
  const info = inspectTableHeader(table);
  if (!info || info.scoreIndex === -1) return null;

  const { headerRow, scoreIndex, solvedHeaderEl, tasks } = info;

  let solvedColVisualIndex = scoreIndex + 1;
  if (!solvedHeaderEl) {
    const scoreTh = headerRow.children[scoreIndex];
    if (!scoreTh) return null;
    const th = document.createElement("th");
    th.className = "no-break au-solved-th";
    th.dataset.auCol = "solved";
    th.title = "Number of accepted problems";
    th.textContent = "Solved";
    scoreTh.insertAdjacentElement("afterend", th);
  } else {
    const thList = Array.from(headerRow.children);
    solvedColVisualIndex = thList.indexOf(solvedHeaderEl);
  }

  const totalCols = Array.from(headerRow.children).reduce((sum, th) => sum + (th.colSpan || 1), 0);

  const rows = Array.from(tbody.children).filter(
    (el) => el.tagName === "TR" && !el.dataset.auUpsolve
  );
  for (const row of rows) {
    syncRowSolvedCell(row, scoreIndex);
  }

  const tfootRows = table.querySelectorAll("tfoot tr");
  for (const row of tfootRows) {
    syncFooterRowSolvedCell(row, scoreIndex);
  }

  return { totalCols, scoreIndex, solvedColVisualIndex, tasks };
}
