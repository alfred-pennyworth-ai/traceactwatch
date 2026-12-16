import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, stat, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeSummary,
  dedupeActions,
  congressURL,
  parseBill,
  deriveStage,
  request,
  parseModels,
  recent,
  streamCatalog,
  joinModels,
  failure,
  historyEntry,
  eventsFor,
  writeChanged,
  readJSON,
} from "../scripts/lib.mjs";
const fixture = async (fixtureName) =>
  JSON.parse(
    await readFile(new URL("./fixtures/" + fixtureName, import.meta.url)),
  );
const billFixture = await fixture("cg-bill.json");
const actionsFixture = await fixture("cg-actions.json");
const cosponsorsFixture = await fixture("cg-cosponsors.json");
const textFixture = await fixture("cg-text.json");
test("real Congress fixtures parse titles, members, text links and committee stage", () => {
  const bill = parseBill(
    billFixture.bill,
    actionsFixture.actions,
    cosponsorsFixture.cosponsors,
    textFixture.textVersions,
  );
  assert.equal(bill.title, "TRACE Act");
  assert.equal(bill.cosponsors.length, 1);
  assert.equal(bill.sponsor.bioguide, "G000583");
  assert.equal(bill.status.stage, "committee");
  assert.equal(bill.status.steps[1].date, "2026-12-09");
  assert.match(bill.text_versions[0].formats.pdf, /\.pdf$/);
  assert.equal(bill.cosponsors[0].original, true);
  assert.equal(bill.actions[0].committees[0].code, "hsif00");
  assert.equal(
    deriveStage(actionsFixture.actions.slice(1), "2026-12-09").stage,
    "introduced",
  );
});
test("stages derive only from chamber passage or enacted-law evidence", () => {
  const actions = [
    {
      actionDate: "2026-12-10",
      type: "Floor",
      sourceSystem: {
        name: "House",
      },
      text: "Passed House",
    },
  ];
  assert.equal(deriveStage(actions, "2026-12-09").stage, "passed_house");
  actions.push({
    actionDate: "2026-12-11",
    actionCode: "17000",
  });
  assert.equal(deriveStage(actions, "2026-12-09").stage, "passed_senate");
  actions.push({
    actionDate: "2026-12-12",
    type: "BecameLaw",
  });
  assert.equal(deriveStage(actions, "2026-12-09").stage, "law");
  assert.equal(
    deriveStage([], null, [
      {
        number: "1",
      },
    ]).stage,
    "law",
  );
  assert.equal(
    deriveStage(
      [
        {
          text: "Passed discussion in committee",
        },
      ],
      "2026-12-09",
    ).stage,
    "introduced",
  );
  assert.equal(
    deriveStage(
      [
        {
          actionCode: 8000,
        },
      ],
      "2026-12-09",
    ).stage,
    "passed_house",
  );
});
test("429 retries once with capped Retry-After; keys stay in headers", async () => {
  const calls = [];
  const waits = [];
  const key = "test-private-key";
  const response = await request("https://example.test/bill?format=json", {
    headers: {
      "X-Api-Key": key,
    },
    wait: async (milliseconds) => waits.push(milliseconds),
    fetcher: async (url, options) => {
      calls.push({
        url,
        options,
      });
      return calls.length === 1
        ? new Response("", {
            status: 429,
            headers: {
              "retry-after": "200",
            },
          })
        : new Response("{}");
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(waits, [60000]);
  assert.ok(
    calls.every(
      (requestCall) =>
        !requestCall.url.includes(key) &&
        requestCall.options.headers["X-Api-Key"] === key,
    ),
  );
  const previous = {
    title: "real",
    source: {
      last_success_at: "2026-12-01",
    },
  };
  const stale = failure(previous, "2026-12-16", Error("http_429"));
  assert.equal(stale.title, "real");
  assert.equal(stale.source.status, "stale");
  assert.equal(stale.source.last_success_at, "2026-12-01");
  assert.equal(
    failure({}, "now", Error("http_404")).source.status,
    "unavailable",
  );
  await assert.rejects(
    request("https://example.test", {
      wait: async () => {},
      fetcher: async () =>
        new Response("", {
          status: 503,
        }),
    }),
    /http_503/,
  );
});
test("HF real parsing, empty THUDM, license and week boundary", async () => {
  const rows = parseModels(await fixture("hf.json"), "Qwen", "Qwen");
  assert.ok(rows.length);
  assert.ok(rows[0].id.startsWith("Qwen/"));
  assert.equal(typeof rows[0].downloads, "number");
  const model = parseModels(
    [
      {
        id: "X/a",
        tags: ["license:mit"],
        createdAt: "2026-12-15T00:00:00Z",
      },
    ],
    "X",
    "X",
  )[0];
  assert.equal(model.license, "mit");
  assert.equal(recent(model, "2026-12-16T00:00:00Z"), true);
  assert.equal(recent(model, "2026-12-30T00:00:00Z"), false);
  assert.equal(recent(model, "2026-12-01T00:00:00Z"), false);
  assert.deepEqual(
    parseModels(await fixture("hf-THUDM.json"), "THUDM", "GLM"),
    [],
  );
  assert.throws(() => parseModels({}, "x", "x"));
});
test("catalog stream filters case-insensitively, tolerates isolated malformed line, validates shape and joins", async () => {
  const text = await readFile(
    new URL("./fixtures/catalog.jsonl", import.meta.url),
    "utf8",
  );
  const raw = JSON.parse(text.split("\n")[0]);
  const org = raw.manifest.repo_id.split("/")[0];
  const rows = await streamCatalog(new Response(text).body, [
    org.toUpperCase(),
  ]);
  assert.equal(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes("magnet"));
  const joined = joinModels(
    [
      {
        id: rows[0].repo_id.toUpperCase(),
      },
      {
        id: "other/missing",
      },
    ],
    rows,
  );
  assert.equal(joined[0].archived, true);
  assert.equal(joined[1].archived, false);
  assert.equal(
    joinModels(
      [
        {
          id: "other/missing",
        },
      ],
      [],
      false,
    )[0].archived,
    null,
  );
  await assert.rejects(
    streamCatalog(new Response('{"wrong":true}\n').body, ["x"]),
    /invalid_catalog_shape/,
  );
});
test("events and history dedupe, one history entry per UTC day", () => {
  const bill = parseBill(
    billFixture.bill,
    actionsFixture.actions,
    cosponsorsFixture.cosponsors,
    textFixture.textVersions,
  );
  const now = "2026-12-16T00:00:00Z";
  const initialEvents = eventsFor(bill, [], [], [], now);
  const repeatedEvents = eventsFor(bill, [], [], initialEvents, now);
  assert.deepEqual(repeatedEvents, initialEvents);
  assert.equal(
    initialEvents.filter((event) => event.type === "action").length,
    2,
  );
  let history = historyEntry([], {
    date: "2026-12-16",
    cosponsors_count: 1,
  });
  assert.deepEqual(
    historyEntry(history, {
      date: "2026-12-17",
      cosponsors_count: 1,
    }),
    history,
  );
  history = historyEntry(history, {
    date: "2026-12-16",
    cosponsors_count: 2,
  });
  assert.equal(history.length, 1);
  assert.equal(history[0].cosponsors_count, 2);
  const model = {
    id: "Qwen/new",
    archived: true,
    created_at: now,
    openface: {
      tier: 0,
      health: "immortal",
    },
  };
  const events = eventsFor({}, [model], [], [], now);
  assert.ok(!events.some((event) => event.type === "archive_change"));
  assert.ok(events.some((event) => event.type === "covered_release"));
  assert.equal(
    eventsFor({}, [model], [model], events, now).length,
    events.length,
  );
});
test("timestamp-only writes leave files byte-identical", async (testContext) => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "traceactwatch-write-"),
  );
  testContext.after(() =>
    rm(temporaryDirectory, { recursive: true, force: true }),
  );
  const path = join(temporaryDirectory, "file.json");
  await writeChanged(path, {
    generated_at: "a",
    source: {
      last_success_at: "a",
      last_attempt_at: "a",
    },
    count: 2,
  });
  const previousValue = await readFile(path, "utf8");
  const mtime = (await stat(path)).mtimeMs;
  await writeChanged(path, {
    generated_at: "b",
    source: {
      last_success_at: "b",
      last_attempt_at: "b",
    },
    count: 2,
  });
  assert.equal(await readFile(path, "utf8"), previousValue);
  assert.equal((await stat(path)).mtimeMs, mtime);
});
test("committed snapshots are finite, consistent and bounded", async () => {
  const files = ["bill", "models", "openface", "summary", "history", "events"];
  for (const snapshotName of files) {
    const value = await readJSON("data/" + snapshotName + ".json");
    assert.ok(value);
    assert.ok(!JSON.stringify(value).includes("NaN"));
  }
  const models = await readJSON("data/models.json");
  const openface = await readJSON("data/openface.json");
  const summary = await readJSON("data/summary.json");
  assert.equal(
    new Set(models.models.map((model) => model.id)).size,
    models.models.length,
  );
  for (const model of models.models) {
    assert.ok(Number.isFinite(model.downloads) && model.downloads >= 0);
    assert.ok(Number.isFinite(model.likes) && model.likes >= 0);
    assert.match(model.url, /^https:\/\/huggingface.co\//);
    assert.ok(["boolean", "object"].includes(typeof model.archived));
    if (model.archived) {
      assert.ok(model.openface && Number.isInteger(model.openface.tier));
    }
  }
  for (const archiveRow of openface.covered_rows) {
    assert.equal(typeof archiveRow.repo_id, "string");
    assert.ok(Number.isInteger(archiveRow.tier));
    assert.ok(Number.isFinite(archiveRow.seeder_count));
  }
  const history = await readJSON("data/history.json");
  assert.equal(
    new Set(history.map((historyRecord) => historyRecord.date)).size,
    history.length,
  );
  const bill = await readJSON("data/bill.json");
  assert.equal(bill.source.status, "ok");
  assert.equal(bill.status.stage, "committee");
  assert.equal(bill.actions.length, 2);
  assert.equal(summary.counts.actions_count, bill.actions.length);
  assert.equal(bill.cosponsors.length, 1);
  assert.equal(bill.cosponsors[0].bioguide, "M001194");
  assert.equal(bill.cosponsors[0].original, true);
  assert.equal(bill.cosponsors[0].sponsorship_date, "2026-12-09");
  assert.equal(
    bill.text_versions[0].formats.pdf,
    "https://www.congress.gov/119/bills/hr11301/BILLS-119hr11301ih.pdf",
  );
  assert.equal(
    summary.counts.cosponsors_count,
    bill.cosponsors.filter((cosponsor) => !cosponsor.withdrawn).length,
  );
  assert.equal(summary.counts.covered_models_tracked, models.models.length);
  const archived = models.models.filter((model) => model.archived).length;
  assert.equal(summary.counts.archived_count, archived);
  assert.equal(
    summary.counts.archived_pct,
    Math.round((archived / models.models.length) * 1000) / 10,
  );
  assert.ok((await stat("data/models.json")).size < 200000);
  assert.ok((await stat("data/openface.json")).size < 150000);
  assert.equal(summary.counts.openface_repos, openface.covered_rows.length);
  for (const sourceState of Object.values(summary.sources)) {
    assert.ok(["ok", "stale", "unavailable"].includes(sourceState.status));
  }
});
test("Congress URLs include format and correctly joined extra parameters", () => {
  const base = "https://api.congress.gov/v3/bill/119/hr/11301";
  assert.equal(congressURL(), base + "?format=json");
  assert.equal(
    congressURL("/actions", {
      limit: 250,
    }),
    base + "/actions?format=json&limit=250",
  );
  assert.equal(
    congressURL("/cosponsors", {
      limit: 250,
    }),
    base + "/cosponsors?format=json&limit=250",
  );
  assert.equal(congressURL("/text"), base + "/text?format=json");
});
test("archive events require valid prior states and only track tier or health", () => {
  const now = "2026-12-16T00:00:00Z";
  const model = {
    id: "Qwen/example",
    archived: true,
    openface: {
      tier: 0,
      health: "immortal",
      seeders: 10,
      revision: "a",
    },
  };
  const changes = (previous) => eventsFor({}, [model], previous, [], now);
  assert.deepEqual(changes([]), []);
  assert.deepEqual(
    changes([
      {
        ...model,
        archived: null,
        openface: null,
      },
    ]),
    [],
  );
  assert.deepEqual(
    changes([
      {
        ...model,
        openface: {
          ...model.openface,
          seeders: 9,
          revision: "b",
        },
      },
    ]),
    [],
  );
  for (const previous of [
    {
      ...model,
      archived: false,
      openface: null,
    },
    {
      ...model,
      openface: {
        ...model.openface,
        tier: 1,
      },
    },
    {
      ...model,
      openface: {
        ...model.openface,
        health: "vulnerable",
      },
    },
  ]) {
    const events = changes([previous]);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "archive_change");
    assert.equal(events[0].detected, true);
    const nextDay = eventsFor(
      {},
      [model],
      [previous],
      events,
      "2026-12-17T00:00:00Z",
    );
    assert.deepEqual(nextDay, events);
  }
  assert.deepEqual(
    eventsFor(
      {},
      [],
      [],
      [
        {
          id: "old",
          date: "2026-11-01",
          type: "action",
        },
      ],
      now,
    ),
    [],
  );
});
test("null Congress fields are safe and missing formats remain empty", () => {
  const bill = parseBill(
    {
      ...billFixture.bill,
      laws: null,
      sponsors: [],
    },
    actionsFixture.actions,
    [],
    [
      {
        type: "Introduced",
      },
    ],
  );
  assert.equal(bill.sponsor.district, null);
  assert.deepEqual(bill.text_versions[0].formats, {});
  assert.equal(bill.status.stage, "committee");
});
test("Retry-After clamps negative delays and falls back for invalid values", async () => {
  for (const [header, expected] of [
    ["-2", 0],
    ["invalid", 1500],
    ["", 1500],
    ["Wed, 16 Dec 2099 00:00:00 GMT", 60000],
  ]) {
    let attempts = 0;
    const waits = [];
    await request("https://example.test", {
      wait: async (delay) => waits.push(delay),
      fetcher: async () =>
        ++attempts === 1
          ? new Response("", {
              status: 429,
              headers: {
                "retry-after": header,
              },
            })
          : new Response("{}"),
    });
    assert.deepEqual(waits, [expected]);
  }
});

test("action dedupe ignores codes and replaces legacy action events", () => {
  const actions = [
    { date: "2026-12-09", text: "Introduced in House", code: "Intro-H" },
    { date: "2026-12-09", text: "Introduced in House", code: "1000" },
  ];
  assert.equal(dedupeActions(actions).length, 1);
  const legacyEvents = actions.map((action) => ({
    id: "action:" + action.date + ":" + action.code + ":" + action.text,
    date: action.date,
    text: action.text,
    type: "action",
  }));
  const events = eventsFor({ actions }, [], [], legacyEvents, "2026-12-16");
  assert.equal(events.length, 1);
  assert.equal(events[0].id, "action:2026-12-09:Introduced in House");
  assert.deepEqual(
    eventsFor({ actions }, [], [], events, "2026-12-16"),
    events,
  );
});

test("archive removal requires valid states and emits a stable detected event", () => {
  const archivedModel = {
    id: "Qwen/example",
    archived: true,
    openface: { tier: 0, health: "immortal" },
  };
  const removedModel = { ...archivedModel, archived: false, openface: null };
  const events = eventsFor(
    {},
    [removedModel],
    [archivedModel],
    [],
    "2026-12-16",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "archive_change");
  assert.equal(events[0].text, "Qwen/example no longer archived");
  assert.equal(events[0].detected, true);
  assert.deepEqual(
    eventsFor({}, [removedModel], [archivedModel], events, "2026-12-17"),
    events,
  );
  assert.deepEqual(
    eventsFor(
      {},
      [{ ...removedModel, archived: null }],
      [archivedModel],
      [],
      "2026-12-16",
    ),
    [],
  );
  assert.deepEqual(eventsFor({}, [removedModel], [], [], "2026-12-16"), []);
});

test("summary timestamp follows snapshot changes and preserves timestamp-only runs", async (testContext) => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "traceactwatch-summary-"),
  );
  testContext.after(() =>
    rm(temporaryDirectory, { recursive: true, force: true }),
  );
  const summaryPath = join(temporaryDirectory, "summary.json");
  const initialSummary = {
    generated_at: "2026-12-16",
    counts: { actions_count: 2 },
  };
  await writeSummary(summaryPath, initialSummary, [], [{ count: 1 }]);
  const initialContents = await readFile(summaryPath, "utf8");
  await writeSummary(
    summaryPath,
    { ...initialSummary, generated_at: "2026-12-17" },
    [{ count: 1, generated_at: "old" }],
    [{ count: 1, generated_at: "new" }],
  );
  assert.equal(await readFile(summaryPath, "utf8"), initialContents);
  await writeSummary(
    summaryPath,
    { ...initialSummary, generated_at: "2026-12-18" },
    [{ count: 1 }],
    [{ count: 2 }],
  );
  assert.equal((await readJSON(summaryPath)).generated_at, "2026-12-18");
  await writeSummary(
    summaryPath,
    { generated_at: "2026-12-19", counts: { actions_count: 3 } },
    [{ count: 2 }],
    [{ count: 2 }],
  );
  assert.equal((await readJSON(summaryPath)).counts.actions_count, 3);
});

test("Git tracks fixtures and excludes harness directories", (testContext) => {
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      stdio: "pipe",
    });
  } catch {
    testContext.skip("Not in a Git checkout");
    return;
  }
  const harnessFiles = execFileSync(
    "git",
    ["ls-files", "--", ".codex", ".claude", ".gemini", ".agents", ".gc"],
    { encoding: "utf8" },
  );
  assert.equal(harnessFiles.trim(), "");
  const trackedFixtures = execFileSync(
    "git",
    ["ls-files", "--", "tests/fixtures"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  for (const fixtureName of [
    "cg-bill.json",
    "cg-actions.json",
    "cg-cosponsors.json",
    "cg-text.json",
    "hf.json",
    "hf-THUDM.json",
    "catalog.jsonl",
  ]) {
    assert.ok(
      trackedFixtures.includes("tests/fixtures/" + fixtureName),
      fixtureName,
    );
  }
});

test("Retry-After HTTP-date uses the remaining time", async (testContext) => {
  testContext.mock.method(Date, "now", () =>
    Date.parse("2026-12-16T00:00:00Z"),
  );
  const waits = [];
  let attempts = 0;
  await request("https://example.test", {
    wait: async (delay) => waits.push(delay),
    fetcher: async () =>
      ++attempts === 1
        ? new Response("", {
            status: 429,
            headers: { "retry-after": "Wed, 16 Dec 2026 00:00:05 GMT" },
          })
        : new Response("{}"),
  });
  assert.deepEqual(waits, [5000]);
});

test("app renders incomplete snapshots and readable source names", async () => {
  const appSource = await readFile("assets/app.js", "utf8");
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const executeApp = new AsyncFunction("document", "fetch", appSource);
  const billSnapshot = await readJSON("data/bill.json");
  const modelSnapshot = { models: [{ id: "Qwen/example", archived: true }] };
  for (const missingField of [
    "id",
    "sources",
    "status",
    "cosponsors",
    "actions",
    "text_versions",
    "sponsor",
    "orgs",
    "stats",
    "per_family",
  ]) {
    const snapshots = {
      bill: structuredClone(billSnapshot),
      models: structuredClone(modelSnapshot),
      openface: {},
      summary: {
        sources: {
          congress: { status: "stale" },
          huggingface: { status: "ok" },
          openface: null,
        },
      },
      events: [],
      history: [],
      run: { generated_by: "build" },
    };
    for (const snapshot of Object.values(snapshots)) {
      delete snapshot[missingField];
    }
    for (const model of snapshots.models.models) {
      delete model[missingField];
    }
    const elements = new Map();
    const documentStub = {
      querySelector(selector) {
        if (!elements.has(selector)) {
          elements.set(selector, {
            value: "",
            append() {},
            addEventListener() {},
          });
        }
        return elements.get(selector);
      },
      querySelectorAll() {
        return [];
      },
      createElement() {
        return {};
      },
    };
    await executeApp(documentStub, async (url) => ({
      ok: true,
      json: async () =>
        url.startsWith("config/")
          ? { families: [] }
          : snapshots[url.slice(5, -5)],
    }));
    assert.ok(elements.get("#events").innerHTML);
    if (missingField !== "sources") {
      assert.match(elements.get("#warning").textContent, /Congress.gov: stale/);
      assert.match(elements.get("#source-status").innerHTML, /Hugging Face/);
      assert.match(elements.get("#source-status").innerHTML, /OpenFace/);
    }
  }
});

test("catalog accepts large rows and final rows without a newline", async () => {
  const catalogRow = {
    manifest: { repo_id: "Qwen/large", repo_type: "model", tier: 0 },
    seeder_count: 1,
    health: "immortal",
    padding: "x".repeat(6058361),
  };
  const catalogLine = JSON.stringify(catalogRow);
  for (const ending of ["\n", ""]) {
    const rows = await streamCatalog(
      new Response(catalogLine + ending).body,
      ["Qwen"],
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].repo_id, "Qwen/large");
    assert.equal(rows[0].padding, undefined);
  }
});

test("catalog rejects rows above 64 million characters with or without a newline", async () => {
  const oversizedLine = "x".repeat(64000001);
  for (const ending of ["\n", ""]) {
    await assert.rejects(
      streamCatalog(new Response(oversizedLine + ending).body, ["Qwen"]),
      /oversized_catalog_line/,
    );
  }
  const chunk = new TextEncoder().encode("x".repeat(1000000));
  let chunksSent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (chunksSent++ < 65) {
        controller.enqueue(chunk);
      } else {
        controller.close();
      }
    },
  });
  await assert.rejects(streamCatalog(body, ["Qwen"]), /oversized_catalog_line/);
});
