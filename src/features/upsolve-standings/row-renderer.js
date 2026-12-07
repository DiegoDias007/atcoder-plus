import { isNonParticipantRow, isSummaryRow } from "../../atcoder/standings-dom.js";
import { el, svgEl } from "../../shared/dom.js";

function makeDashCell(kind, fallbackClassName, harvester) {
  const tpl = harvester.getDashTemplate(kind);
  const td = document.createElement("td");
  if (tpl) {
    td.className = tpl.className || fallbackClassName;
    const inner = tpl.innerNode
      ? tpl.innerNode.cloneNode(true)
      : el("span", { className: "au-dash", text: "-" });
    if (tpl.color) inner.style.color = tpl.color;
    td.appendChild(inner);
    return td;
  }
  td.className = fallbackClassName;
  td.appendChild(
    kind === "result"
      ? el("p", { className: "au-result-line au-dash", text: "-" })
      : el("span", { className: "au-dash", text: "-" })
  );
  return td;
}

function buildFallbackSearchSvg() {
  const svg = svgEl("svg", {
    class: "au-search-svg",
    viewBox: "0 0 16 16",
    width: 13,
    height: 13,
    "aria-hidden": "true",
  });
  svg.append(
    svgEl("circle", {
      cx: 6.5,
      cy: 6.5,
      r: 4.5,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.8,
    }),
    svgEl("line", {
      x1: 10,
      y1: 10,
      x2: 14.2,
      y2: 14.2,
      stroke: "currentColor",
      "stroke-width": 2,
      "stroke-linecap": "round",
    })
  );
  return svg;
}

export function removeUpsolveRows(tbody) {
  for (const node of tbody.querySelectorAll('tr[data-au-upsolve="true"]')) node.remove();
}

export function syncHiddenNonParticipantRows(tbody, hiddenUsersSet) {
  for (const row of tbody.children) {
    if (row.tagName !== "TR" || row.dataset.auUpsolve) continue;
    if (!isNonParticipantRow(row)) {
      row.classList.remove("au-hidden-row");
      continue;
    }
    const userLink = row.querySelector('a[href^="/users/"]');
    const name = ((userLink ? userLink.textContent : row.children[1]?.textContent) || "").trim();
    row.classList.toggle("au-hidden-row", Boolean(name && hiddenUsersSet.has(name.toLowerCase())));
  }
}

export function findUpsolveInsertionAnchor(tbody) {
  for (const child of tbody.children) {
    if (
      child.tagName === "TR" &&
      !child.dataset.auUpsolve &&
      (isNonParticipantRow(child) || isSummaryRow(child))
    ) {
      return child;
    }
  }
  return null;
}

export function buildUpsolveUserRow(
  row,
  { contestId, totalCols, taskScreenNames, currentUserScreenName, harvester }
) {
  const isSelf =
    currentUserScreenName && row.username.toLowerCase() === currentUserScreenName.toLowerCase();
  const selfClasses = isSelf
    ? harvester.getSelfRowClasses().length > 0
      ? harvester.getSelfRowClasses()
      : ["warning"]
    : [];
  const tr = el("tr", {
    className: ["au-upsolve-row", ...selfClasses].join(" "),
    dataset: { auUpsolve: "true" },
  });
  const meta = harvester.getUserMeta(row.username);
  const displayName = meta?.displayName || row.username;

  // 1. Rank cell
  tr.appendChild(makeDashCell("rank", "standings-rank", harvester));

  // 2. User cell
  const userChildren = [];
  if (meta?.flagSrc) userChildren.push(el("img", { src: meta.flagSrc, alt: "" }), " ");
  if (meta?.iconSrc) {
    userChildren.push(
      el("img", {
        src: meta.iconSrc,
        className: meta.iconSrc.includes("/assets/user/") ? "user-rating-stage-s" : "",
        alt: "",
      }),
      " "
    );
  }
  const nativeIcon = harvester.getSearchIconNode();
  userChildren.push(
    el("span", { className: "au-practice-star", title: "Out of contest / Upsolved", text: "*" }),
    el(
      "a",
      { className: "username", href: `/users/${encodeURIComponent(row.username)}` },
      el("span", { className: meta?.ratingClass || "user-unrated", text: displayName })
    ),
    el(
      "a",
      {
        className: "au-submissions-link",
        href: `/contests/${encodeURIComponent(contestId)}/submissions?f.User=${encodeURIComponent(row.username)}`,
        title: `view ${displayName}'s submissions`,
      },
      nativeIcon ? nativeIcon.cloneNode(true) : buildFallbackSearchSvg()
    )
  );
  tr.appendChild(el("td", { className: "standings-username" }, userChildren));

  // 3. Score cell
  const scoreChildren = [
    el("span", { className: "standings-score", text: String(row.totalScore) }),
  ];
  if (row.totalWrong > 0) {
    scoreChildren.push(" ", el("span", { className: "standings-wa", text: `(${row.totalWrong})` }));
  }
  tr.appendChild(
    el(
      "td",
      { className: "standings-result" },
      el("p", { className: "au-result-line" }, scoreChildren)
    )
  );

  // 4. Solved cell
  tr.appendChild(
    el(
      "td",
      { className: "standings-result au-solved-cell", dataset: { auCol: "solved" } },
      el(
        "p",
        { className: "au-result-line" },
        el("span", { className: "au-solved-num", text: String(row.solvedCount) })
      )
    )
  );

  // 5. Task cells
  for (const taskScreenName of taskScreenNames) {
    const res = row.taskResults[taskScreenName];
    if (!res) {
      tr.appendChild(makeDashCell("result", "standings-result", harvester));
      continue;
    }
    let content = null;
    if (res.accepted) {
      const linkChildren = [el("span", { className: "standings-ac", text: String(res.score) })];
      if (res.wrongCount > 0)
        linkChildren.push(
          " ",
          el("span", { className: "standings-wa", text: `(${res.wrongCount})` })
        );
      content = el(
        "a",
        {
          href:
            res.submissionUrl ||
            `/contests/${encodeURIComponent(contestId)}/submissions?f.Task=${encodeURIComponent(taskScreenName)}&f.User=${encodeURIComponent(row.username)}`,
          target: "_blank",
          rel: "noopener noreferrer",
          title: `View ${row.username}'s latest AC submission`,
        },
        linkChildren
      );
    } else if (res.wrongCount > 0) {
      content = el("span", { className: "standings-wa", text: `(${res.wrongCount})` });
    }
    tr.appendChild(
      el("td", { className: "standings-result" }, el("p", { className: "au-result-line" }, content))
    );
  }

  // 6. Pad trailing cells for third-party extensions
  for (let extra = 4 + taskScreenNames.length; extra < totalCols; extra++) {
    tr.appendChild(makeDashCell("result", "standings-result", harvester));
  }

  return tr;
}
