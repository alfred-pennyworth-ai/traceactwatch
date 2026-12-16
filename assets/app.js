const selectElement = (selector) => document.querySelector(selector);
const escapeHTML = (inputValue) =>
  String(inputValue ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
const number = (numericValue) =>
  numericValue == null ? "Unavailable" : Number(numericValue).toLocaleString();
const date = (inputValue) =>
  inputValue
    ? new Date(
        inputValue.length === 10 ? inputValue + "T12:00:00Z" : inputValue,
      ).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "Unavailable";
const timestamp = (inputValue) =>
  inputValue
    ? '<time title="' +
      escapeHTML(inputValue) +
      '" datetime="' +
      escapeHTML(inputValue) +
      '">' +
      escapeHTML(new Date(inputValue).toLocaleString()) +
      "</time>"
    : "Unavailable";
const sourceNames = {
  congress: "Congress.gov",
  huggingface: "Hugging Face",
  openface: "OpenFace",
};
const stageNames = {
  introduced: "Introduced",
  committee: "Committee",
  passed_house: "Passed House",
  passed_senate: "Passed Senate",
  law: "Law",
};
const fetchData = async (file) => {
  try {
    const response = await fetch("data/" + file + ".json");
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  }
};
const sourceLine = (label, url, sourceState) =>
  '<a href="' +
  url +
  '">' +
  label +
  "</a> · " +
  escapeHTML(sourceState?.status || "unavailable") +
  " · Updated " +
  timestamp(sourceState?.last_success_at) +
  (sourceState?.error ? " · " + escapeHTML(sourceState.error) : "");
const tile = (value, label) =>
  '<article class="ds-stat"><strong>' +
  escapeHTML(value) +
  '</strong><p class="ds-muted">' +
  escapeHTML(label) +
  "</p></article>";
const [bill, models, openface, summary, events, history, run] =
  await Promise.all(
    ["bill", "models", "openface", "summary", "events", "history", "run"].map(
      fetchData,
    ),
  );
const config = await fetch("config/families.json")
  .then((response) => (response.ok ? response.json() : null))
  .catch(() => null);
const families = config?.families || [];
if (!bill?.introduced_date) {
  selectElement("#stepper").innerHTML =
    "<li>Bill data unavailable from Congress.gov.</li>";
  selectElement("#cosponsors").innerHTML = tile("Unavailable", "Cosponsors");
}
if (summary) {
  selectElement("#freshness").innerHTML = timestamp(summary.generated_at);
  const bad = Object.entries(summary.sources || {}).filter(
    ([, sourceState]) => sourceState?.status !== "ok",
  );
  selectElement("#warning").textContent = bad.length
    ? " · Warning: " +
      bad
        .map(
          ([name, sourceState]) =>
            (sourceNames[name] || name) +
            ": " +
            (sourceState?.status || "unavailable"),
        )
        .join(", ")
    : "";
  selectElement("#source-status").innerHTML = Object.entries(
    summary.sources || {},
  )
    .map(
      ([key, sourceState]) =>
        "<p>" +
        escapeHTML(sourceNames[key] || key) +
        ": " +
        escapeHTML(sourceState?.status || "unavailable") +
        " · " +
        timestamp(sourceState?.last_success_at) +
        "</p>",
    )
    .join("");
}
if (run?.generated_at) {
  selectElement("#checked").innerHTML =
    " · checked " + timestamp(run.generated_at);
}
if (bill?.introduced_date) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const dateParts = Object.fromEntries(
    parts.map((datePart) => [datePart.type, datePart.value]),
  );
  const days = Math.floor(
    (Date.UTC(+dateParts.year, +dateParts.month - 1, +dateParts.day) -
      Date.parse(bill.introduced_date + "T00:00:00Z")) /
      86400000,
  );
  selectElement("#day").textContent =
    number(days) + (days === 1 ? " day" : " days") + " since introduction";
  selectElement("#stage").textContent =
    stageNames[bill.status?.stage] || "Unavailable";
  selectElement("#bill-title").textContent =
    "H.R. " + bill.number + " · " + bill.title;
  selectElement("#sponsor-line").textContent =
    "Sponsor: " +
    (bill.sponsor?.name || "Unavailable") +
    ". Cosponsors: " +
    ((bill.cosponsors || [])
      .filter((cosponsor) => !cosponsor.withdrawn)
      .map((cosponsor) => cosponsor.name)
      .join("; ") || "None");
  selectElement("#stepper").innerHTML = (bill.status?.steps || [])
    .map(
      (stageStep) =>
        '<li class="' +
        (stageStep.complete ? "complete" : "") +
        '"' +
        (stageStep.stage === bill.status?.stage ? ' aria-current="step"' : "") +
        ">" +
        stageNames[stageStep.stage] +
        "<small>" +
        (stageStep.date ? date(stageStep.date) : "No action recorded") +
        "</small></li>",
    )
    .join("");
  selectElement("#latest").textContent =
    date(bill.latest_action?.actionDate) +
    " · " +
    (bill.latest_action?.text || "Unavailable");
  selectElement("#committee").textContent =
    "Committee: " +
    ([
      ...new Set(
        (bill.actions || [])
          .flatMap((action) => action.committees || [])
          .map((committee) => committee.name),
      ),
    ].join("; ") || "Unavailable");
  selectElement("#actions-list").innerHTML = (bill.actions || [])
    .map(
      (action) =>
        "<li>" +
        escapeHTML(date(action.date)) +
        " · " +
        escapeHTML(action.text) +
        "</li>",
    )
    .join("");
  selectElement("#text-links").innerHTML = (bill.text_versions || [])
    .map(
      (textVersion) =>
        "<p>" +
        escapeHTML(textVersion.type) +
        " · " +
        escapeHTML(date(textVersion.date)) +
        " " +
        Object.entries(textVersion.formats || {})
          .map(
            ([formatName, url]) =>
              '<a href="' +
              escapeHTML(url) +
              '">' +
              escapeHTML(formatName.toUpperCase()) +
              " ↗</a>",
          )
          .join(" · ") +
        "</p>",
    )
    .join("");
  const activeCosponsors = (bill.cosponsors || []).filter(
    (cosponsor) => !cosponsor.withdrawn,
  );
  const partySplit = ["D", "R", "I"]
    .map(
      (party) =>
        party +
        ": " +
        activeCosponsors.filter((cosponsor) => cosponsor.party === party)
          .length,
    )
    .join(" · ");
  selectElement("#cosponsors").innerHTML =
    tile(number(activeCosponsors.length), "Cosponsors · " + partySplit) +
    [bill.sponsor || {}, ...(bill.cosponsors || [])]
      .map(
        (member, memberIndex) =>
          '<article class="ds-card ' +
          (!memberIndex ? "sponsor" : "") +
          '"><p class="ds-eyebrow">' +
          (!memberIndex
            ? "Sponsor"
            : member.withdrawn
              ? "Withdrawn cosponsor"
              : "Cosponsor") +
          "</p><h3>" +
          escapeHTML(member.name) +
          "</h3><p>" +
          escapeHTML(
            [member.party, member.state, member.district]
              .filter((value) => value != null)
              .join("–"),
          ) +
          "</p>" +
          (memberIndex
            ? "<p>" +
              date(member.sponsorship_date) +
              " · Original: " +
              (member.original ? "yes" : "no") +
              "</p>"
            : "") +
          "</article>",
      )
      .join("");
  const change = new Map([[bill.introduced_date, 0]]);
  for (const cosponsor of bill.cosponsors || []) {
    if (!cosponsor.sponsorship_date) {
      continue;
    }
    change.set(
      cosponsor.sponsorship_date,
      (change.get(cosponsor.sponsorship_date) || 0) + 1,
    );
    if (cosponsor.withdrawn) {
      change.set(
        cosponsor.withdrawn,
        (change.get(cosponsor.withdrawn) || 0) - 1,
      );
    }
  }
  let count = 0;
  const series = [...change]
    .sort(([earlierDate], [laterDate]) => earlierDate.localeCompare(laterDate))
    .map(([sponsorshipDate, countChange]) => ({
      date: sponsorshipDate,
      count: (count += countChange),
    }));
  const start = Date.parse(series[0].date);
  const end = Math.max(
    Date.parse(today),
    start + 86400000,
    Date.parse(series.at(-1).date),
  );
  const maximumCount = Math.max(
    1,
    ...series.map((seriesPoint) => seriesPoint.count),
  );
  let path = "M 20 130";
  for (const seriesPoint of series) {
    const horizontalPosition =
      20 + ((Date.parse(seriesPoint.date) - start) / (end - start)) * 660;
    const verticalPosition = 130 - (seriesPoint.count / maximumCount) * 100;
    path += " H " + horizontalPosition + " V " + verticalPosition;
  }
  path += " H 680";
  selectElement("#cosponsor-chart").innerHTML =
    '<svg viewBox="0 0 700 160" role="img" aria-label="' +
    escapeHTML(
      series
        .map(
          (seriesPoint) =>
            date(seriesPoint.date) + ": " + seriesPoint.count + " cosponsors",
        )
        .join("; "),
    ) +
    '"><path d="M20 30V130H680" fill="none" stroke="var(--ds-line)"/><path d="' +
    path +
    '" fill="none" stroke="var(--ds-accent)" stroke-width="3"/><text x="20" y="154">' +
    escapeHTML(date(series[0].date)) +
    '</text><text x="550" y="154">' +
    escapeHTML(date(today)) +
    '</text><text x="20" y="20">' +
    maximumCount +
    " cosponsor" +
    (maximumCount === 1 ? "" : "s") +
    "</text></svg><p>" +
    escapeHTML(
      series
        .map((seriesPoint) => date(seriesPoint.date) + ": " + seriesPoint.count)
        .join(" · "),
    ) +
    "</p>";
  const saved = history?.at(-1);
  selectElement("#chart-note").textContent =
    "Cumulative sponsorships minus withdrawals. " +
    (saved?.cosponsors_count === activeCosponsors.length
      ? "Latest history count agrees."
      : "History comparison unavailable or differs from current snapshot.");
}
selectElement("#bill-source").innerHTML = sourceLine(
  "Congress.gov — Library of Congress",
  "https://www.congress.gov/bill/119th-congress/house-bill/11301",
  bill?.source,
);
const counts = summary?.counts || {};
selectElement("#model-stats").innerHTML =
  tile(
    number(counts.covered_models_tracked),
    "Potentially covered models tracked",
  ) +
  tile(
    counts.archived_pct == null
      ? "Unavailable"
      : counts.archived_pct.toFixed(1) + "%",
    "Of tracked models archived",
  ) +
  tile(number(counts.openface_repos), "OpenFace repos from these orgs") +
  tile(number(counts.new_releases), "New releases this week");
selectElement("#model-source").innerHTML =
  sourceLine(
    "Hugging Face Hub API",
    "https://huggingface.co/docs/hub/api",
    models?.source,
  ) +
  "<br>" +
  Object.entries(models?.orgs || {})
    .map(
      ([organization, sourceState]) =>
        escapeHTML(organization) +
        ": " +
        escapeHTML(sourceState?.status || "unavailable") +
        " · " +
        timestamp(sourceState?.last_success_at),
    )
    .join(" / ");
let sortField = "downloads";
let direction = -1;
const rows = models?.models || [];
for (const familyConfig of families) {
  const option = document.createElement("option");
  option.value = familyConfig.family;
  option.textContent =
    familyConfig.family +
    " (" +
    rows.filter((model) => model.family === familyConfig.family).length +
    ")";
  selectElement("#family").append(option);
}
function render() {
  const filtered = rows
    .filter(
      (model) =>
        (!selectElement("#family").value ||
          model.family === selectElement("#family").value) &&
        (model.id || "")
          .toLowerCase()
          .includes(selectElement("#search").value.toLowerCase()),
    )
    .sort((leftModel, rightModel) => {
      const leftSortValue = leftModel[sortField] ?? "";
      const rightSortValue = rightModel[sortField] ?? "";
      return (
        direction *
        (typeof leftSortValue === "number"
          ? leftSortValue - rightSortValue
          : String(leftSortValue).localeCompare(String(rightSortValue)))
      );
    });
  selectElement("#results").textContent =
    models?.source?.status === "unavailable"
      ? "Model data unavailable"
      : number(filtered.length) +
        " of " +
        number(rows.length) +
        " tracked models";
  selectElement("#model-rows").innerHTML =
    filtered
      .map(
        (model) =>
          '<tr><td><a href="' +
          escapeHTML(model.url) +
          '">' +
          escapeHTML(model.id) +
          "</a></td><td>" +
          escapeHTML(model.family) +
          "</td><td>" +
          number(model.downloads) +
          "</td><td>" +
          number(model.likes) +
          "</td><td>" +
          escapeHTML(model.license) +
          "</td><td>" +
          date(model.last_modified) +
          "</td><td>" +
          (model.archived
            ? '<a class="ds-badge" href="https://openface.co/">Archived · Tier ' +
              model.openface?.tier +
              " · " +
              escapeHTML(model.openface?.health) +
              "</a>"
            : model.archived === null
              ? "Unavailable"
              : "Not archived") +
          "</td></tr>",
      )
      .join("") || '<tr><td colspan="7">No matching models.</td></tr>';
}
selectElement("#family").addEventListener("change", render);
selectElement("#search").addEventListener("input", render);
document.querySelectorAll("[data-sort]").forEach((sortHeader) =>
  sortHeader.querySelector("button").addEventListener("click", () => {
    direction = sortField === sortHeader.dataset.sort ? -direction : 1;
    sortField = sortHeader.dataset.sort;
    document
      .querySelectorAll("[data-sort]")
      .forEach((tableHeader) => tableHeader.removeAttribute("aria-sort"));
    sortHeader.setAttribute(
      "aria-sort",
      direction === 1 ? "ascending" : "descending",
    );
    render();
  }),
);
render();
const stats = openface?.stats || {};
selectElement("#archive-stats").innerHTML = [
  ["total_repos", "Total repos"],
  ["total_models", "Total models"],
  ["tier0_coverage_pct", "Tier-0 coverage (%)"],
  ["immortal_count", "Immortal · 10+ seeders"],
  ["vulnerable_count", "Vulnerable · 3–9 seeders"],
  ["endangered_count", "Endangered · fewer than 3 seeders"],
  ["rescued_count", "Rescued"],
]
  .map(([statName, label]) => tile(number(stats[statName]), label))
  .join("");
selectElement("#family-archives").innerHTML = (openface?.per_family || [])
  .map(
    (familyArchive) =>
      "<p><strong>" +
      escapeHTML(familyArchive.family) +
      "</strong><br>" +
      number(familyArchive.models) +
      " model repos · " +
      number(familyArchive.repos) +
      " all repos</p>",
  )
  .join("");
selectElement("#archive-source").innerHTML = sourceLine(
  "OpenFace catalog & stats",
  "https://openface.co/",
  openface?.source,
);
const week = (events || []).filter(
  (event) =>
    Date.parse(event.date) >= Date.now() - 7 * 86400000 &&
    Date.parse(event.date) <= Date.now(),
);
selectElement("#events").innerHTML =
  week
    .map(
      (event) =>
        '<li><time datetime="' +
        escapeHTML(event.date) +
        '">' +
        date(event.date) +
        (event.detected ? " · detected" : "") +
        "</time><span>" +
        escapeHTML(event.text) +
        "</span></li>",
    )
    .join("") || "<li>No changes recorded in the last seven days.</li>";
selectElement("#events-source").innerHTML =
  "Congress.gov, Hugging Face & OpenFace · Snapshot updated " +
  timestamp(summary?.generated_at) +
  ". See source statuses above.";
