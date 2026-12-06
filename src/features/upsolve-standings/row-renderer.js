import { isNonParticipantRow, isSummaryRow } from "../../atcoder/standings-dom.js";

function applyDashCell(td, kind, fallbackClassName, harvester) {
  const tpl = harvester.getDashTemplate(kind);
  if (tpl) {
    td.className = tpl.className || fallbackClassName;
    if (tpl.innerNode) {
      const clone = tpl.innerNode.cloneNode(true);
      if (tpl.color) clone.style.color = tpl.color;
      td.appendChild(clone);
    } else {
      const span = document.createElement("span");
      span.className = "au-dash";
      if (tpl.color) span.style.color = tpl.color;
      span.textContent = "-";
      td.appendChild(span);
    }
    return;
  }

  td.className = fallbackClassName;
  if (kind === "result") {
    const p = document.createElement("p");
    p.className = "au-result-line au-dash";
    p.textContent = "-";
    td.appendChild(p);
  } else {
    const span = document.createElement("span");
    span.className = "au-dash";
    span.textContent = "-";
    td.appendChild(span);
  }
}

function buildFallbackSearchSvg() {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("class", "au-search-svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");

  const circle = document.createElementNS(svgNS, "circle");
  circle.setAttribute("cx", "6.5");
  circle.setAttribute("cy", "6.5");
  circle.setAttribute("r", "4.5");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.8");

  const line = document.createElementNS(svgNS, "line");
  line.setAttribute("x1", "10");
  line.setAttribute("y1", "10");
  line.setAttribute("x2", "14.2");
  line.setAttribute("y2", "14.2");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("stroke-linecap", "round");

  svg.appendChild(circle);
  svg.appendChild(line);
  return svg;
}

export function removeUpsolveRows(tbody) {
  const existing = tbody.querySelectorAll('tr[data-au-upsolve="true"]');
  for (const el of existing) {
    el.remove();
  }
}

export function syncHiddenNonParticipantRows(tbody, hiddenUsersSet) {
  for (const row of tbody.children) {
    if (row.tagName !== "TR" || row.dataset.auUpsolve) continue;
    if (!isNonParticipantRow(row)) {
      row.classList.remove("au-hidden-row");
      continue;
    }
    const userLink = row.querySelector('a[href^="/users/"]');
    const name = (userLink ? userLink.textContent : row.children[1]?.textContent || "").trim();
    const shouldHide = Boolean(name && hiddenUsersSet.has(name.toLowerCase()));
    row.classList.toggle("au-hidden-row", shouldHide);
  }
}

export function findUpsolveInsertionAnchor(tbody) {
  for (const child of tbody.children) {
    if (child.tagName !== "TR" || child.dataset.auUpsolve) continue;
    if (isNonParticipantRow(child) || isSummaryRow(child)) {
      return child;
    }
  }
  return null;
}

export function buildUpsolveUserRow(
  row,
  { contestId, totalCols, taskScreenNames, currentUserScreenName, harvester }
) {
  const tr = document.createElement("tr");
  tr.className = "au-upsolve-row";
  tr.dataset.auUpsolve = "true";

  const isSelf =
    currentUserScreenName && row.username.toLowerCase() === currentUserScreenName.toLowerCase();
  if (isSelf) {
    const nativeClasses = harvester.getSelfRowClasses();
    const selfClasses = nativeClasses.length > 0 ? nativeClasses : ["warning"];
    tr.classList.add(...selfClasses);
  }

  // 1. Rank cell: "-" (matches native AtCoder non-participant rows)
  const rankTd = document.createElement("td");
  applyDashCell(rankTd, "rank", "standings-rank", harvester);
  tr.appendChild(rankTd);

  // 2. User cell: [flag & rating icon] * username [hover search link]
  const userTd = document.createElement("td");
  userTd.className = "standings-username";
  const meta = harvester.getUserMeta(row.username);

  if (meta?.prefixNodes?.length > 0) {
    for (const node of meta.prefixNodes) {
      userTd.appendChild(node.cloneNode(true));
      userTd.appendChild(document.createTextNode(" "));
    }
  } else {
    if (meta?.flagSrc) {
      const img = document.createElement("img");
      img.src = meta.flagSrc;
      img.alt = "";
      userTd.appendChild(img);
      userTd.appendChild(document.createTextNode(" "));
    }
    if (meta?.iconSrc) {
      const iconImg = document.createElement("img");
      iconImg.src = meta.iconSrc;
      iconImg.alt = "";
      userTd.appendChild(iconImg);
      userTd.appendChild(document.createTextNode(" "));
    }
  }

  const star = document.createElement("span");
  star.className = "au-practice-star";
  star.title = "Out of contest / Upsolved";
  star.textContent = "*";
  userTd.appendChild(star);

  const displayName = meta?.displayName || row.username;
  const userLink = document.createElement("a");
  userLink.className = "username";
  userLink.href = `/users/${encodeURIComponent(row.username)}`;
  const userSpan = document.createElement("span");
  userSpan.className = meta?.ratingClass || "user-unrated";
  userSpan.textContent = displayName;
  userLink.appendChild(userSpan);
  userTd.appendChild(userLink);

  const subsLink = document.createElement("a");
  subsLink.className = "au-submissions-link";
  subsLink.href = `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(row.username)}`;
  subsLink.title = `view ${displayName}'s submissions`;
  const nativeIcon = harvester.getSearchIconNode();
  subsLink.appendChild(nativeIcon ? nativeIcon.cloneNode(true) : buildFallbackSearchSvg());
  userTd.appendChild(subsLink);
  tr.appendChild(userTd);

  // 3. Score cell: totalScore (totalWrong)
  const scoreTd = document.createElement("td");
  scoreTd.className = "standings-result";
  const scoreP = document.createElement("p");
  scoreP.className = "au-result-line";
  const scoreSpan = document.createElement("span");
  scoreSpan.className = "standings-score";
  scoreSpan.textContent = String(row.totalScore);
  scoreP.appendChild(scoreSpan);
  if (row.totalWrong > 0) {
    scoreP.appendChild(document.createTextNode(" "));
    const waSpan = document.createElement("span");
    waSpan.className = "standings-wa";
    waSpan.textContent = `(${row.totalWrong})`;
    scoreP.appendChild(waSpan);
  }
  scoreTd.appendChild(scoreP);
  tr.appendChild(scoreTd);

  // 4. Solved cell
  const solvedTd = document.createElement("td");
  solvedTd.className = "standings-result au-solved-cell";
  solvedTd.dataset.auCol = "solved";
  const solvedP = document.createElement("p");
  solvedP.className = "au-result-line";
  const solvedSpan = document.createElement("span");
  solvedSpan.className = "au-solved-num";
  solvedSpan.textContent = String(row.solvedCount);
  solvedP.appendChild(solvedSpan);
  solvedTd.appendChild(solvedP);
  tr.appendChild(solvedTd);

  // 5. Task cells (A, B, C, ...)
  for (const taskScreenName of taskScreenNames) {
    const taskTd = document.createElement("td");
    taskTd.className = "standings-result";
    const res = row.taskResults[taskScreenName];

    if (!res) {
      applyDashCell(taskTd, "result", "standings-result", harvester);
    } else {
      const taskP = document.createElement("p");
      taskP.className = "au-result-line";

      if (res.accepted) {
        const link = document.createElement("a");
        link.className = "au-cell-link";
        link.href =
          res.submissionUrl ||
          `/contests/${encodeURIComponent(contestId)}/submissions?f.Task=${encodeURIComponent(taskScreenName)}&f.User=${encodeURIComponent(row.username)}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.title = `View ${row.username}'s latest AC submission`;

        const acSpan = document.createElement("span");
        acSpan.className = "standings-ac";
        acSpan.textContent = String(res.score);
        link.appendChild(acSpan);

        if (res.wrongCount > 0) {
          link.appendChild(document.createTextNode(" "));
          const waSpan = document.createElement("span");
          waSpan.className = "standings-wa";
          waSpan.textContent = `(${res.wrongCount})`;
          link.appendChild(waSpan);
        }

        taskP.appendChild(link);
      } else if (res.wrongCount > 0) {
        const waSpan = document.createElement("span");
        waSpan.className = "standings-wa";
        waSpan.textContent = `(${res.wrongCount})`;
        taskP.appendChild(waSpan);
      }

      taskTd.appendChild(taskP);
    }

    tr.appendChild(taskTd);
  }

  // 6. Pad trailing cells if third-party extensions (e.g. ac-predictor) added extra columns
  const renderedCols = 4 + taskScreenNames.length;
  for (let extra = renderedCols; extra < totalCols; extra++) {
    const padTd = document.createElement("td");
    applyDashCell(padTd, "result", "standings-result", harvester);
    tr.appendChild(padTd);
  }

  return tr;
}
