import {
  congressURL,
  dedupeActions,
  writeSummary,
  readJSON,
  writeChanged,
  request,
  parseBill,
  parseModels,
  streamCatalog,
  joinModels,
  recent,
  failure,
  historyEntry,
  eventsFor,
  sleep,
} from "./lib.mjs";
import { writeFile } from "node:fs/promises";
const snapshotNames = ["bill", "models", "openface", "history", "events"];
const previousSnapshots = await Promise.all(
  snapshotNames.map((name) => readJSON("data/" + name + ".json")),
);
const now = new Date().toISOString();
const config = await readJSON("config/families.json");
const previousBill = await readJSON("data/bill.json", {});
const previousModels = await readJSON("data/models.json", {
  models: [],
  orgs: {},
});
const previousOpenface = await readJSON("data/openface.json", {
  covered_rows: [],
});
const successfulSource = () => ({
  status: "ok",
  last_success_at: now,
  last_attempt_at: now,
  error: null,
});
let bill;
try {
  const headers = {
    "X-Api-Key": process.env.CONGRESS_API_KEY || "DEMO_KEY",
  };
  const fetchCongress = async (path = "", parameters = {}) =>
    (
      await request(congressURL(path, parameters), {
        headers,
      })
    ).json();
  const { bill: billResponse } = await fetchCongress();
  if (!billResponse?.introducedDate) {
    throw Error("invalid_congress_shape");
  }
  const counts = {
    actions: billResponse.actions?.count,
    cosponsors: billResponse.cosponsors?.count,
    text: billResponse.textVersions?.count,
  };
  if (
    billResponse.updateDate !== previousBill.api_update_date ||
    JSON.stringify(counts) !== JSON.stringify(previousBill.api_counts) ||
    !previousBill.actions ||
    !previousBill.cosponsors ||
    !previousBill.text_versions
  ) {
    const actionsResponse = await fetchCongress("/actions", {
      limit: 250,
    });
    const cosponsorsResponse = await fetchCongress("/cosponsors", {
      limit: 250,
    });
    const textResponse = await fetchCongress("/text");
    bill = parseBill(
      billResponse,
      actionsResponse.actions,
      cosponsorsResponse.cosponsors,
      textResponse.textVersions,
    );
  } else {
    bill = {
      ...previousBill,
    };
  }
  bill.source = successfulSource();
} catch (error) {
  bill = failure(previousBill, now, error);
}
if (bill.actions) {
  bill.actions = dedupeActions(bill.actions);
}
bill = await writeChanged("data/bill.json", bill);
const orgStates = {};
const allModels = [];
for (const familyConfig of config.families) {
  for (const org of familyConfig.orgs) {
    try {
      const query = (sort) =>
        "https://huggingface.co/api/models?" +
        new URLSearchParams({
          author: org,
          sort,
          direction: "-1",
          limit: String(sort === "downloads" ? config.TOP_N : 20),
          full: "true",
        });
      const top = await (await request(query("downloads"))).json();
      await sleep(300);
      const newest = await (await request(query("createdAt"))).json();
      const rows = [
        ...parseModels(top, org, familyConfig.family),
        ...parseModels(newest, org, familyConfig.family).filter((model) =>
          recent(model, now, config.NEW_DAYS),
        ),
      ];
      allModels.push(
        ...new Map(rows.map((model) => [model.id, model])).values(),
      );
      orgStates[org] = successfulSource();
    } catch (error) {
      allModels.push(
        ...previousModels.models.filter((model) => model.org === org),
      );
      orgStates[org] = failure(
        {
          source: previousModels.orgs[org],
        },
        now,
        error,
      ).source;
    }
    await sleep(300);
  }
}
let openface;
try {
  const stats = await (
    await request("https://openface.co/api/v1/stats")
  ).json();
  for (const fieldName of [
    "total_repos",
    "total_models",
    "tier0_coverage_pct",
    "endangered_count",
    "vulnerable_count",
    "immortal_count",
  ]) {
    if (!Number.isFinite(stats[fieldName])) {
      throw Error("invalid_stats_shape");
    }
  }
  const response = await request(
    "https://openface.co/api/v1/snapshot/catalog.jsonl",
  );
  const rows = await streamCatalog(
    response.body,
    config.families.flatMap((familyConfig) => familyConfig.orgs),
  );
  const keys = [
    "total_repos",
    "verified_repos",
    "total_models",
    "total_datasets",
    "total_bytes",
    "verified_bytes",
    "endangered_count",
    "vulnerable_count",
    "immortal_count",
    "rescued_count",
    "active_seed_nodes",
    "active_swarm_seeders",
    "tier0_coverage_pct",
  ];
  openface = {
    stats: Object.fromEntries(
      keys
        .filter((fieldName) => Number.isFinite(stats[fieldName]))
        .map((fieldName) => [fieldName, stats[fieldName]]),
    ),
    fetched_at: now,
    covered_rows: rows,
    per_family: config.families.map((familyConfig) => {
      const organizations = new Set(
        familyConfig.orgs.map((organization) => organization.toLowerCase()),
      );
      const familyRows = rows.filter((archiveRow) =>
        organizations.has(archiveRow.repo_id.split("/")[0].toLowerCase()),
      );
      return {
        family: familyConfig.family,
        repos: familyRows.length,
        models: familyRows.filter((archiveRow) => archiveRow.repo_type === "model")
          .length,
      };
    }),
    source: successfulSource(),
  };
} catch (error) {
  openface = failure(previousOpenface, now, error);
}
openface = await writeChanged("data/openface.json", openface);
const models = joinModels(
  allModels,
  openface.covered_rows || [],
  openface.source.status !== "unavailable",
).sort((leftModel, rightModel) => leftModel.id.localeCompare(rightModel.id));
const statuses = Object.values(orgStates);
const modelStatus = statuses.every((sourceState) => sourceState.status === "ok")
  ? "ok"
  : models.length
    ? "stale"
    : "unavailable";
const modelSource = {
  status: modelStatus,
  last_success_at:
    modelStatus === "ok" ? now : previousModels.source?.last_success_at || null,
  last_attempt_at: now,
  error: modelStatus === "ok" ? null : "org_failure",
};
const modelData = await writeChanged("data/models.json", {
  generated_at: now,
  models,
  orgs: orgStates,
  source: modelSource,
});
const archived = models.filter((model) => model.archived).length;
const available = openface.source.status !== "unavailable" && models.length > 0;
const counts = {
  cosponsors_count:
    bill.cosponsors?.filter((cosponsor) => !cosponsor.withdrawn).length ?? null,
  actions_count: bill.actions?.length ?? null,
  stage: bill.status?.stage ?? null,
  covered_models_tracked: modelStatus === "unavailable" ? null : models.length,
  archived_count: available ? archived : null,
  archived_pct: available
    ? Math.round((archived / models.length) * 1000) / 10
    : null,
  new_releases:
    modelStatus === "unavailable"
      ? null
      : models.filter((model) => recent(model, now, config.NEW_DAYS)).length,
  openface_repos:
    openface.source.status === "unavailable"
      ? null
      : openface.covered_rows.length,
};
const history = await readJSON("data/history.json", []);
await writeChanged(
  "data/history.json",
  historyEntry(history, {
    date: now.slice(0, 10),
    ...Object.fromEntries(
      [
        "cosponsors_count",
        "actions_count",
        "stage",
        "covered_models_tracked",
        "archived_count",
        "archived_pct",
      ].map((fieldName) => [fieldName, counts[fieldName]]),
    ),
  }),
);
await writeChanged(
  "data/events.json",
  eventsFor(
    bill,
    models,
    previousModels.models,
    await readJSON("data/events.json", []),
    now,
  ),
);
const currentSnapshots = await Promise.all(
  snapshotNames.map((name) => readJSON("data/" + name + ".json")),
);
await writeSummary(
  "data/summary.json",
  {
    generated_at: now,
    counts,
    sources: {
      congress: bill.source,
      huggingface: modelData.source,
      openface: openface.source,
    },
  },
  previousSnapshots,
  currentSnapshots,
);
await writeFile(
  "data/run.json",
  JSON.stringify(
    {
      generated_at: now,
      sources: {
        congress: {
          ...bill.source,
          last_attempt_at: now,
        },
        huggingface: {
          ...modelData.source,
          last_attempt_at: now,
        },
        openface: {
          ...openface.source,
          last_attempt_at: now,
        },
      },
      orgs: orgStates,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  JSON.stringify({
    counts,
    statuses: {
      congress: bill.source.status,
      huggingface: modelStatus,
      openface: openface.source.status,
    },
  }),
);
