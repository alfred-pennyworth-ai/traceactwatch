import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  readFile,
  mkdtemp,
  readdir,
  access,
  rm,
  cp,
  mkdir,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const read = (filePath) => readFile(filePath, "utf8");
const previewURL = "https://example.test/preview/";
const productionURL = "https://example.test/site/";
async function build(
  testContext,
  environment,
  url = environment === "prod" ? productionURL : previewURL,
  prodURL = productionURL,
) {
  const buildDirectory = await mkdtemp(
    join(tmpdir(), "traceactwatch-" + environment + "-"),
  );
  testContext.after(() => rm(buildDirectory, { recursive: true, force: true }));
  execFileSync(process.execPath, ["scripts/build-site.mjs", buildDirectory], {
    env: {
      ...process.env,
      DEPLOY_ENV: environment,
      FEEDBACK: environment === "preview" ? "1" : "0",
      SITE_URL: url,
      PROD_URL: prodURL,
      GITHUB_SHA: "abcdef1234567890",
    },
  });
  return buildDirectory;
}
test("preview and prod metadata, feedback, sitemap, base URL, analytics and CNAME", async (testContext) => {
  const previewDirectory = await build(testContext, "preview");
  const productionDirectory = await build(testContext, "prod");
  const previewHTML = await read(join(previewDirectory, "index.html"));
  const productionHTML = await read(join(productionDirectory, "index.html"));
  assert.match(previewHTML, /<body class="has-feedback">/);
  assert.doesNotMatch(productionHTML, /has-feedback/);
  const sourceCSS = await read("assets/style.css");
  assert.equal(await read(join(previewDirectory, "assets/style.css")), sourceCSS);
  assert.equal(
    await read(join(productionDirectory, "assets/style.css")),
    sourceCSS.slice(0, sourceCSS.indexOf("\n/* Preview feedback layout start */")),
  );
  assert.equal(
    createHash("sha256")
      .update(await readFile(join(productionDirectory, "assets/style.css")))
      .digest("hex"),
    "6ca601634945833f79351c6644269ed793f14ca0659a5cd1601c1bf61dcfe8e2",
    "production CSS remains byte-identical to the pre-feedback layout",
  );
  assert.equal(
    productionHTML
      .replace('\n    <link rel="canonical" href="' + productionURL + '" />', "")
      .replace('\n    <meta name="build-commit" content="abcdef123456" />', ""),
    (await read("index.html")).replaceAll("%%SITE_URL%%", productionURL),
    "production HTML only receives existing deployment metadata",
  );
  assert.match(previewHTML, /name="robots" content="noindex"/);
  assert.ok(
    previewHTML.includes('rel="canonical" href="' + productionURL + '"'),
  );
  assert.match(
    previewHTML,
    /feedback.js" data-repo="alfred-pennyworth-ai\/traceactwatch"/,
  );
  assert.doesNotMatch(productionHTML, /feedback\.(js|css)|name="robots"/);
  assert.ok(
    productionHTML.includes('rel="canonical" href="' + productionURL + '"'),
  );
  for (const [buildDirectory, url] of [
    [previewDirectory, previewURL],
    [productionDirectory, productionURL],
  ]) {
    const pageHTML = await read(join(buildDirectory, "index.html"));
    assert.ok(pageHTML.includes('property="og:url" content="' + url + '"'));
    assert.ok(
      pageHTML.includes(
        'property="og:image" content="' + url + 'assets/og.png"',
      ),
    );
    assert.match(pageHTML, /name="twitter:card" content="summary_large_image"/);
    const notFoundHTML = await read(join(buildDirectory, "404.html"));
    assert.ok(
      notFoundHTML.indexOf("<base") <
        notFoundHTML.indexOf("assets/analytics.js"),
    );
    assert.match(notFoundHTML, /noindex/);
    assert.equal(
      notFoundHTML.includes('class="has-feedback"'),
      buildDirectory === previewDirectory,
    );
    assert.match(pageHTML, /href="assets\/favicon.svg"/);
    assert.match(notFoundHTML, /href="assets\/favicon.svg"/);
    assert.ok(JSON.parse(await read(join(buildDirectory, "data/run.json"))));
    assert.doesNotMatch(notFoundHTML, /rel="canonical"/);
    assert.match(
      await read(join(buildDirectory, "assets/analytics.js")),
      new RegExp(
        'env: "' +
          (buildDirectory === previewDirectory ? "preview" : "prod") +
          '"',
      ),
    );
  }
  await assert.rejects(access(join(previewDirectory, "CNAME")));
  await assert.rejects(access(join(previewDirectory, "sitemap.xml")));
  assert.equal(
    (await read(join(productionDirectory, "CNAME"))).trim(),
    "example.test",
  );
  const sitemap = await read(join(productionDirectory, "sitemap.xml"));
  assert.ok(sitemap.includes(productionURL));
  assert.ok(!sitemap.includes(previewURL));
  assert.equal(
    await read(join(productionDirectory, "robots.txt")),
    "User-agent: *\nAllow: /\nSitemap: " + productionURL + "sitemap.xml\n",
  );
  await assert.rejects(access(join(productionDirectory, "assets/feedback.js")));
  const png = await readFile("assets/og.png");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.ok(png.length < 150000);
  const github = await build(
    testContext,
    "prod",
    "https://example.github.io/repo/",
    "https://example.github.io/repo/",
  );
  await assert.rejects(access(join(github, "CNAME")));
});
test("URL validation and replacement callbacks preserve literal dollar sequences", async (testContext) => {
  const buildDirectory = await build(
    testContext,
    "preview",
    "https://example.test/$&/",
  );
  assert.ok(
    (await read(join(buildDirectory, "index.html"))).includes(
      "https://example.test/$&amp;/assets/og.png",
    ),
  );
  const invalidDir = await mkdtemp(join(tmpdir(), "traceactwatch-invalid-"));
  testContext.after(() => rm(invalidDir, { recursive: true, force: true }));
  assert.throws(() =>
    execFileSync(process.execPath, ["scripts/build-site.mjs", invalidDir], {
      env: {
        ...process.env,
        SITE_URL: "javascript:bad",
      },
      stdio: "pipe",
    }),
  );
});
test("shared assets retain exact reference hashes", async () => {
  const hashes = JSON.parse(await read("tests/reference-hashes.json"));
  for (const [path, expected] of Object.entries(hashes)) {
    assert.equal(
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
      expected,
      path,
    );
  }
});
test("design system, accessible table and relative shipped paths", async () => {
  const designCSS = await read("assets/ds.css");
  const pageHTML = await read("index.html");
  assert.match(designCSS, /@font-face/);
  assert.match(designCSS, /font-display:\s*swap/);
  assert.match(designCSS, /prefers-reduced-motion/);
  assert.match(designCSS, /focus-visible/);
  assert.match(designCSS, /#1d4ed8/);
  assert.match(pageHTML, /aria-live="polite"/);
  assert.match(pageHTML, /aria-sort="descending"/);
  assert.match(pageHTML, /<caption>/);
  assert.match(pageHTML, /Skip to content/);
  async function scan(buildDirectory) {
    for (const entry of await readdir(buildDirectory, {
      withFileTypes: true,
    })) {
      const path = join(buildDirectory, entry.name);
      if (entry.isDirectory()) {
        await scan(path);
      } else if (/\.(html|js|css|json|xml)$/.test(path)) {
        const fileContents = await read(path);
        assert.doesNotMatch(fileContents, /(?:href|src)=["']\/(?!\/)/, path);
        assert.doesNotMatch(fileContents, /apyx|gpusd/i, path);
        assert.doesNotMatch(
          fileContents,
          /alfred-pennyworth-ai\.github\.io/,
          path,
        );
      }
    }
  }
  await scan("assets");
  await scan("data");
  await scan("config");
  for (const file of ["index.html", "404.html"]) {
    const text = await read(file);
    assert.doesNotMatch(text, /(?:href|src)=["']\/(?!\/)/);
    assert.doesNotMatch(text, /apyx|gpusd|alfred-pennyworth-ai\.github\.io/i);
  }
});

test("build supplies run metadata when refresh has never run", async (testContext) => {
  const sourceDirectory = await mkdtemp(
    join(tmpdir(), "traceactwatch-no-run-"),
  );
  testContext.after(() =>
    rm(sourceDirectory, { recursive: true, force: true }),
  );
  await mkdir(join(sourceDirectory, "data"));
  await mkdir(join(sourceDirectory, "assets"));
  await mkdir(join(sourceDirectory, "config"));
  for (const filename of ["index.html", "404.html"]) {
    await cp(filename, join(sourceDirectory, filename));
  }
  await writeFile(
    join(sourceDirectory, "assets/analytics.js"),
    'const environment = "%%DEPLOY_ENV%%";',
  );
  const outputDirectory = join(sourceDirectory, "output");
  execFileSync(
    process.execPath,
    [resolve("scripts/build-site.mjs"), outputDirectory],
    {
      cwd: sourceDirectory,
      env: { ...process.env, DEPLOY_ENV: "preview" },
    },
  );
  assert.deepEqual(
    JSON.parse(await read(join(outputDirectory, "data/run.json"))),
    { generated_by: "build" },
  );
});

test("build preserves existing run metadata byte for byte", async (testContext) => {
  const sourceDirectory = await mkdtemp(
    join(tmpdir(), "traceactwatch-existing-run-"),
  );
  testContext.after(() =>
    rm(sourceDirectory, { recursive: true, force: true }),
  );
  for (const directory of ["data", "assets", "config"]) {
    await mkdir(join(sourceDirectory, directory));
  }
  for (const filename of ["index.html", "404.html"]) {
    await cp(filename, join(sourceDirectory, filename));
  }
  await writeFile(
    join(sourceDirectory, "assets/analytics.js"),
    'const environment = "%%DEPLOY_ENV%%";',
  );
  const runContents = '{ "generated_at": "2026-12-16", "sources": "refreshed" }\n';
  await writeFile(join(sourceDirectory, "data/run.json"), runContents);
  const outputDirectory = join(sourceDirectory, "output");
  execFileSync(
    process.execPath,
    [resolve("scripts/build-site.mjs"), outputDirectory],
    {
      cwd: sourceDirectory,
      env: { ...process.env, DEPLOY_ENV: "preview" },
    },
  );
  assert.equal(await read(join(outputDirectory, "data/run.json")), runContents);
});
