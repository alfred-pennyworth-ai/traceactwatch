import { readFile, writeFile } from "node:fs/promises";
export const BILL_URL =
  "https://www.congress.gov/bill/119th-congress/house-bill/11301";
export function congressURL(path = "", parameters = {}) {
  const url = new URL("https://api.congress.gov/v3/bill/119/hr/11301" + path);
  url.search = new URLSearchParams({
    format: "json",
    ...parameters,
  });
  return url.href;
}
export const stages = [
  "introduced",
  "committee",
  "passed_house",
  "passed_senate",
  "law",
];
export const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
export async function request(
  url,
  { fetcher = fetch, headers = {}, wait = sleep } = {},
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetcher(url, {
        headers: {
          "User-Agent":
            "traceactwatch (+https://github.com/alfred-pennyworth-ai/traceactwatch)",
          ...headers,
        },
        signal: AbortSignal.timeout(90000),
      });
    } catch {
      throw Error("network_error");
    }
    if (response.ok) {
      return response;
    }
    if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
      const raw = response.headers.get("retry-after");
      const seconds = Number(raw);
      const delay = raw
        ? Number.isFinite(seconds)
          ? seconds * 1000
          : Date.parse(raw) - Date.now()
        : 1500;
      await wait(
        Number.isFinite(delay) ? Math.max(0, Math.min(60000, delay)) : 1500,
      );
      continue;
    }
    throw Error("http_" + response.status);
  }
}
export function deriveStage(actions = [], introduced, laws = []) {
  const dates = {};
  if (introduced) {
    dates.introduced = introduced;
  }
  for (const action of actions) {
    const text = action.text || "";
    const code = String(action.actionCode || action.code || "");
    const type = action.type || "";
    const chamber =
      action.sourceSystem?.name || action.chamber || action.source || "";
    const date = action.actionDate || action.date;
    if (
      /Referred to/i.test(text) ||
      (type === "IntroReferral" && action.committees?.length)
    ) {
      dates.committee = date;
    }
    if (
      code === "8000" ||
      (/House/i.test(chamber) &&
        type === "Floor" &&
        /passed|agreed to/i.test(text))
    ) {
      dates.passed_house = date;
    }
    if (
      code === "17000" ||
      (/Senate/i.test(chamber) &&
        type === "Floor" &&
        /passed|agreed to/i.test(text))
    ) {
      dates.passed_senate = date;
    }
    if (code === "36000" || type === "BecameLaw") {
      dates.law = date;
    }
  }
  if ((laws || []).length) {
    dates.law = dates.law || null;
  }
  const stage =
    stages.filter((stageName) => Object.hasOwn(dates, stageName)).at(-1) ||
    "introduced";
  return {
    stage,
    steps: stages.map((stageName) => ({
      stage: stageName,
      date: dates[stageName] || null,
      complete: Object.hasOwn(dates, stageName),
    })),
  };
}
export function parseBill(billResponse, actions, cosponsors, text) {
  if (
    !billResponse?.introducedDate ||
    !Array.isArray(actions) ||
    !Array.isArray(cosponsors) ||
    !Array.isArray(text)
  ) {
    throw Error("invalid_congress_shape");
  }
  const member = (memberData = {}) => ({
    name: memberData.fullName,
    party: memberData.party,
    state: memberData.state,
    district: memberData.district ?? null,
    bioguide: memberData.bioguideId,
  });
  return {
    congress: billResponse.congress,
    type: billResponse.type,
    number: billResponse.number,
    title: billResponse.title,
    introduced_date: billResponse.introducedDate,
    sponsor: member(billResponse.sponsors?.[0]),
    cosponsors: cosponsors.map((cosponsor) => ({
      ...member(cosponsor),
      sponsorship_date: cosponsor.sponsorshipDate,
      original: !!cosponsor.isOriginalCosponsor,
      withdrawn: cosponsor.withdrawnDate || null,
    })),
    actions: dedupeActions(
      actions.map((action) => ({
        date: action.actionDate,
        text: action.text,
        code: action.actionCode || null,
        type: action.type || null,
        chamber: action.sourceSystem?.name || null,
        committees:
          action.committees?.map((committee) => ({
            name: committee.name,
            code: committee.systemCode,
          })) || [],
      })),
    ),
    latest_action: billResponse.latestAction,
    text_versions: text.map((textVersion) => ({
      type: textVersion.type,
      date: textVersion.date,
      formats: Object.fromEntries(
        (textVersion.formats || [])
          .filter((format) => typeof format.url === "string")
          .map((format) => [
            format.url.endsWith(".pdf")
              ? "pdf"
              : format.url.endsWith(".xml")
                ? "xml"
                : "htm",
            format.url,
          ]),
      ),
    })),
    api_update_date: billResponse.updateDate,
    api_counts: {
      actions: billResponse.actions?.count,
      cosponsors: billResponse.cosponsors?.count,
      text: billResponse.textVersions?.count,
    },
    legislation_url: billResponse.legislationUrl || BILL_URL,
    status: deriveStage(
      actions,
      billResponse.introducedDate,
      billResponse.laws,
    ),
  };
}
export function parseModels(rows, org, family) {
  if (!Array.isArray(rows) || rows.some((row) => typeof row.id !== "string")) {
    throw Error("invalid_hf_shape");
  }
  return rows.map((row) => ({
    id: row.id,
    org,
    family,
    downloads: Number(row.downloads) || 0,
    likes: Number(row.likes) || 0,
    license:
      row.tags?.find((tag) => tag.startsWith("license:"))?.slice(8) ||
      row.cardData?.license ||
      "unknown",
    created_at: row.createdAt || null,
    last_modified: row.lastModified || null,
    pipeline_tag: row.pipeline_tag || null,
    gated: row.gated ?? false,
    url: "https://huggingface.co/" + row.id,
    archived: false,
    openface: null,
  }));
}
export async function streamCatalog(body, orgs) {
  const allowed = new Set(
    orgs.map((organization) => organization.toLowerCase()),
  );
  const maximumLineLength = 64000000;
  const rows = [];
  let buffer = "";
  let valid = 0;
  let malformed = 0;
  function line(lineText) {
    if (lineText.length > maximumLineLength) {
      throw Error("oversized_catalog_line");
    }
    if (!lineText.trim()) {
      return;
    }
    let catalogRow;
    try {
      catalogRow = JSON.parse(lineText);
    } catch {
      malformed++;
      return;
    }
    const manifest = catalogRow.manifest;
    if (
      !manifest?.repo_id ||
      !manifest.repo_type ||
      !Number.isInteger(manifest.tier) ||
      typeof catalogRow.seeder_count !== "number" ||
      typeof catalogRow.health !== "string"
    ) {
      malformed++;
      return;
    }
    valid++;
    if (allowed.has(manifest.repo_id.split("/")[0].toLowerCase())) {
      rows.push({
        repo_id: manifest.repo_id,
        repo_type: manifest.repo_type,
        revision: manifest.revision,
        tier: manifest.tier,
        health: catalogRow.health,
        seeder_count: catalogRow.seeder_count,
        verified_org: catalogRow.verified_org ?? null,
        updated_at: catalogRow.updated_at ?? null,
        total_size_bytes: manifest.total_size_bytes,
        license: manifest.license ?? "unknown",
      });
    }
  }
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
      line(buffer.slice(0, newlineIndex));
      buffer = buffer.slice(newlineIndex + 1);
    }
    if (buffer.length > maximumLineLength) {
      throw Error("oversized_catalog_line");
    }
  }
  line(buffer);
  if (!valid || malformed > Math.max(3, valid * 0.02)) {
    throw Error("invalid_catalog_shape");
  }
  return rows.sort((leftArchiveRow, rightArchiveRow) =>
    leftArchiveRow.repo_id.localeCompare(rightArchiveRow.repo_id),
  );
}
export function joinModels(models, rows, available = true) {
  const index = new Map(
    rows
      .filter((row) => row.repo_type === "model")
      .map((archiveRow) => [archiveRow.repo_id.toLowerCase(), archiveRow]),
  );
  return models.map((model) => {
    const row = index.get(model.id.toLowerCase());
    return {
      ...model,
      archived: available ? !!row : null,
      openface: row
        ? {
            tier: row.tier,
            health: row.health,
            seeders: row.seeder_count,
            revision: row.revision,
          }
        : null,
    };
  });
}
export function recent(model, now, days = 7) {
  return (
    !!model.created_at &&
    Date.parse(model.created_at) <= Date.parse(now) &&
    Date.parse(model.created_at) >= Date.parse(now) - days * 86400000
  );
}
export function stable(value) {
  return JSON.stringify(value, (fieldName, fieldValue) =>
    [
      "generated_at",
      "last_attempt_at",
      "fetched_at",
      "last_success_at",
    ].includes(fieldName)
      ? undefined
      : fieldValue,
  );
}
export async function readJSON(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}
export async function writeChanged(path, value) {
  const previousValue = await readJSON(path);
  if (stable(previousValue) === stable(value)) {
    return previousValue;
  }
  await writeFile(path, JSON.stringify(value) + "\n");
  return value;
}
export function failure(previous, now, error) {
  return {
    ...previous,
    source: {
      status: previous?.source?.last_success_at ? "stale" : "unavailable",
      last_success_at: previous?.source?.last_success_at || null,
      last_attempt_at: now,
      error: error.message || "source_error",
    },
  };
}
export function historyEntry(history, entry) {
  const last = history.at(-1);
  if (
    last &&
    stable({
      ...last,
      date: null,
    }) ===
      stable({
        ...entry,
        date: null,
      })
  ) {
    return history;
  }
  return [
    ...history.filter((historyRecord) => historyRecord.date !== entry.date),
    entry,
  ];
}
export function eventsFor(bill, models, previousModels, oldEvents, now) {
  const events = [
    ...new Map(
      oldEvents.map((event) => {
        const normalizedEvent =
          event.type === "action"
            ? { ...event, id: "action:" + event.date + ":" + event.text }
            : event;
        return [normalizedEvent.id, normalizedEvent];
      }),
    ).values(),
  ];
  const add = (event) => {
    if (!events.some((existingEvent) => existingEvent.id === event.id)) {
      events.push(event);
    }
  };
  for (const cosponsor of bill.cosponsors || []) {
    add({
      id: "cosponsor:" + cosponsor.bioguide,
      type: "new_cosponsor",
      date: cosponsor.sponsorship_date,
      text: cosponsor.name + " became a cosponsor",
    });
    if (cosponsor.withdrawn) {
      add({
        id: "withdrawn:" + cosponsor.bioguide,
        type: "withdrawn_cosponsor",
        date: cosponsor.withdrawn,
        text: cosponsor.name + " withdrew as cosponsor",
      });
    }
  }
  for (const action of dedupeActions(bill.actions || [])) {
    add({
      id: "action:" + action.date + ":" + action.text,
      type: "action",
      date: action.date,
      text: action.text,
    });
  }
  const previousById = new Map(
    previousModels.map((model) => [model.id, model]),
  );
  for (const model of models) {
    if (model.created_at) {
      add({
        id: "release:" + model.id,
        type: "covered_release",
        date: model.created_at,
        text: model.id + " released",
        url: model.url,
      });
    }
    const previous = previousById.get(model.id);
    const archiveState = (model) =>
      model.archived
        ? [true, model.openface?.tier, model.openface?.health]
        : [false];
    if (
      typeof model.archived === "boolean" &&
      (!model.archived || model.openface) &&
      previous &&
      typeof previous.archived === "boolean" &&
      stable(archiveState(previous)) !== stable(archiveState(model))
    ) {
      add({
        id:
          "archive:" +
          model.id +
          ":" +
          stable(archiveState(previous)) +
          ":" +
          stable(archiveState(model)),
        type: "archive_change",
        date: now,
        detected: true,
        text: model.archived
          ? model.id +
            " archive: Tier " +
            model.openface.tier +
            " · " +
            model.openface.health
          : model.id + " no longer archived",
      });
    }
  }
  return events
    .filter(
      (event) => Date.parse(event.date) >= Date.parse(now) - 30 * 86400000,
    )
    .sort(
      (leftEvent, rightEvent) =>
        rightEvent.date.localeCompare(leftEvent.date) ||
        leftEvent.id.localeCompare(rightEvent.id),
    );
}
export function dedupeActions(actions = []) {
  return [
    ...new Map(
      actions.map((action) => [
        JSON.stringify([action.date || action.actionDate, action.text]),
        action,
      ]),
    ).values(),
  ];
}
export async function writeSummary(
  path,
  summary,
  previousSnapshots,
  currentSnapshots,
) {
  const snapshotsChanged =
    stable(previousSnapshots) !== stable(currentSnapshots);
  if (snapshotsChanged) {
    await writeFile(path, JSON.stringify(summary) + "\n");
    return summary;
  }
  return writeChanged(path, summary);
}
