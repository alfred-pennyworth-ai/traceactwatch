import { access, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
const outputDir = process.argv[2] || "_site";
const deployEnv = process.env.DEPLOY_ENV || "preview";
if (!["preview", "prod"].includes(deployEnv)) {
  throw Error("Invalid DEPLOY_ENV");
}
const feedback = process.env.FEEDBACK ?? (deployEnv === "preview" ? "1" : "0");
if (!["0", "1"].includes(feedback)) {
  throw Error("Invalid FEEDBACK");
}
function validatedURL(value) {
  const url = new URL(value);
  if (
    !/^https?:$/.test(url.protocol) ||
    /["<>]/.test(value) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw Error("Invalid deployment URL");
  }
  if (!url.pathname.endsWith("/")) {
    url.pathname += "/";
  }
  return url.href;
}
const siteURL = validatedURL(
  process.env.SITE_URL ||
    (deployEnv === "prod"
      ? "https://alfred-pennyworth-ai.github.io/traceactwatch-prod/"
      : "https://alfred-pennyworth-ai.github.io/traceactwatch/"),
);
const prodURL = validatedURL(
  process.env.PROD_URL ||
    "https://alfred-pennyworth-ai.github.io/traceactwatch-prod/",
);
const escapeHTML = (value) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
await rm(outputDir, {
  recursive: true,
  force: true,
});
await mkdir(`${outputDir}/data`, {
  recursive: true,
});
for (const file of ["index.html", "404.html"]) {
  let html = await readFile(file, "utf8");
  if (feedback === "1") {
    html = html.replace(/<body\b([^>]*)>/, (match, attributes) => {
      const classAttribute = /\bclass=(['"])(.*?)\1/;
      return classAttribute.test(attributes)
        ? `<body${attributes.replace(classAttribute, (match, quote, classes) => `class=${quote}${classes} has-feedback${quote}`)}>`
        : `<body${attributes} class="has-feedback">`;
    });
  }
  const head = [];
  if (deployEnv === "preview" || file === "404.html") {
    head.push('<meta name="robots" content="noindex" />');
  }
  if (file !== "404.html") {
    head.push(
      `<link rel="canonical" href="${escapeHTML(prodURL)}${file === "index.html" ? "" : file}" />`,
    );
  }
  if (process.env.GITHUB_SHA) {
    head.push(
      `<meta name="build-commit" content="${process.env.GITHUB_SHA.slice(0, 12).replace(/[^a-zA-Z0-9]/g, "")}" />`,
    );
  }
  if (feedback === "1") {
    head.push(
      '<link rel="stylesheet" href="assets/feedback.css" />',
      '<script src="assets/feedback.js" data-repo="alfred-pennyworth-ai/traceactwatch" defer></script>',
    );
  }
  if (!/<meta name="viewport"[^>]*>/.test(html)) {
    throw Error(`Missing viewport anchor in ${file}`);
  }
  await writeFile(
    `${outputDir}/${file}`,
    html
      .replace(
        /(property="og:url" content=")%%SITE_URL%%/,
        (match, prefix) =>
          prefix + escapeHTML(deployEnv === "prod" ? prodURL : siteURL),
      )
      .replaceAll("%%SITE_URL%%", () => escapeHTML(siteURL))
      .replace(
        /(<meta name="viewport"[^>]*>)/,
        (match, anchor) => `${anchor}\n    ${head.join("\n    ")}`,
      ),
  );
}
await cp("assets", `${outputDir}/assets`, {
  recursive: true,
});
for (const file of await readdir("data")) {
  if (file.endsWith(".json")) {
    await cp(`data/${file}`, `${outputDir}/data/${file}`);
  }
}
await writeFile(`${outputDir}/.nojekyll`, "");
const analyticsPath = `${outputDir}/assets/analytics.js`;
await writeFile(
  analyticsPath,
  (await readFile(analyticsPath, "utf8")).replaceAll(
    "%%DEPLOY_ENV%%",
    deployEnv,
  ),
);
if (feedback === "0") {
  // Preserve the production stylesheet's bytes before preview layout rules.
  const stylePath = `${outputDir}/assets/style.css`;
  try {
    await writeFile(
      stylePath,
      (await readFile(stylePath, "utf8")).replace(
        /\n\/\* Preview feedback layout start \*\/[\s\S]*?\/\* Preview feedback layout end \*\/\n/,
        "",
      ),
    );
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  for (const file of ["feedback.js", "feedback.css"]) {
    await rm(`${outputDir}/assets/${file}`, {
      force: true,
    });
  }
}
const host = new URL(prodURL).hostname;
if (deployEnv === "prod" && !host.endsWith(".github.io")) {
  await writeFile(`${outputDir}/CNAME`, `${host}\n`);
}
console.log(`Built ${outputDir} for ${siteURL} (${deployEnv})`);
if (deployEnv === "prod") {
  await writeFile(
    `${outputDir}/sitemap.xml`,
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${escapeHTML(prodURL)}</loc></url></urlset>\n`,
  );
  await writeFile(
    `${outputDir}/robots.txt`,
    `User-agent: *\nAllow: /\nSitemap: ${prodURL}sitemap.xml\n`,
  );
} else {
  await writeFile(`${outputDir}/robots.txt`, "User-agent: *\nDisallow: /\n");
}
await cp("config", `${outputDir}/config`, {
  recursive: true,
});
try {
  await access(`${outputDir}/data/run.json`);
} catch (error) {
  if (error?.code !== "ENOENT") {
    throw error;
  }
  await writeFile(
    `${outputDir}/data/run.json`,
    JSON.stringify({
      generated_by: "build",
    }) + "\n",
  );
}
