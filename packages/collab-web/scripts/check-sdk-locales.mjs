import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const presetRoot = resolve(clientRoot, "../render-preset");
const CONTENT_LOCALE_PACKAGE_COUNT = 70;
const CLIENT_LOCALE_PACKAGE_COUNT = 8;
const SDK_LOCALE_PACKAGE_COUNT = CONTENT_LOCALE_PACKAGE_COUNT + CLIENT_LOCALE_PACKAGE_COUNT;
// Packages whose locales/styles are intentionally excluded or re-exported by another included package:
// - @univerjs-pro/license: matches univer-pro/examples (no user-facing locale needed in viewer bundles)
// - @univerjs-pro/embed-unit-ui: its locale and CSS are re-exported by @univerjs-pro/embed-ui
const IGNORED_TRANSITIVE_PACKAGES = new Set([
  "@univerjs-pro/license",
  "@univerjs-pro/embed-unit-ui"
]);
const locales = [
  "en-US",
  "fr-FR",
  "zh-CN",
  "ru-RU",
  "zh-TW",
  "zh-HK",
  "vi-VN",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "ca-ES",
  "sk-SK",
  "pt-BR",
  "de-DE",
  "it-IT",
  "id-ID",
  "pl-PL"
];
const failures = [];

for (const locale of locales) {
  verifyGeneratedImports(
    resolve(presetRoot, "src/locales/generated", `${locale}.ts`),
    presetRoot,
    CONTENT_LOCALE_PACKAGE_COUNT,
    locale
  );
  verifyGeneratedImports(
    resolve(clientRoot, "src/core/locales/generated", `${locale}.ts`),
    clientRoot,
    CLIENT_LOCALE_PACKAGE_COUNT,
    locale
  );
}

verifyReachableRenderPresetAssets();

if (failures.length > 0) {
  throw new Error(`Gateway Human View SDK locale coverage failed:\n${failures.join("\n")}`);
}

console.log(
  `Verified ${SDK_LOCALE_PACKAGE_COUNT} SDK package locale exports across ${locales.length} Gateway locales.`
);

function verifyGeneratedImports(file, packageOwnerRoot, expectedCount, locale) {
  const source = readFileSync(file, "utf8");
  const specifiers = [...source.matchAll(/from "([^"\n]+\/locale\/[^"\n]+)"/gu)].map(
    (match) => match[1]
  );
  if (specifiers.length !== expectedCount) {
    failures.push(
      `${file}: expected ${expectedCount} package locales for ${locale}, found ${specifiers.length}`
    );
  }
  for (const specifier of specifiers) {
    verifyLocaleExport(packageOwnerRoot, specifier, locale);
  }
}

function verifyLocaleExport(packageOwnerRoot, specifier, locale) {
  const packageName = specifier.slice(0, specifier.indexOf("/locale/"));
  const packageRoot = resolve(packageOwnerRoot, "node_modules", packageName);
  const manifestPath = resolve(packageRoot, "package.json");
  if (!existsSync(manifestPath)) {
    failures.push(`${packageName} · ${locale}: package is not installed for ${packageOwnerRoot}`);
    return;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const localeExport = manifest.exports?.["./locale/*"];
  const targets =
    typeof localeExport === "string"
      ? { default: localeExport }
      : localeExport && typeof localeExport === "object"
        ? localeExport
        : undefined;
  if (targets === undefined) {
    failures.push(`${packageName} · ${locale}: package has no ./locale/* export`);
    return;
  }

  for (const [condition, target] of Object.entries(targets)) {
    if (typeof target !== "string") {
      continue;
    }
    const exportedFile = resolve(packageRoot, target.replaceAll("*", locale));
    if (!existsSync(exportedFile)) {
      failures.push(`${packageName} · ${locale}: missing ${condition} export ${target}`);
    }
  }
}

function verifyReachableRenderPresetAssets() {
  const indexSource = readFileSync(resolve(presetRoot, "src/index.ts"), "utf8");
  const stylesSource = readFileSync(resolve(presetRoot, "src/styles.css"), "utf8");
  const enLocaleSource = readFileSync(
    resolve(presetRoot, "src/locales/generated/en-US.ts"),
    "utf8"
  );
  const includedLocales = new Set(
    [...enLocaleSource.matchAll(/from "([^"\n]+)\/locale\/en-US"/gu)].map((match) => match[1])
  );
  const rootRequire = createRequire(resolve(presetRoot, "package.json"));
  const seeds = [
    ...new Set([...indexSource.matchAll(/from "(@univerjs(?:-pro)?\/[^"/]+)"/gu)].map((m) => m[1]))
  ];
  const visited = new Map();
  const queue = seeds.map((name) => ({ name, fromRequire: rootRequire }));

  while (queue.length > 0) {
    const { name, fromRequire } = queue.shift();
    if (visited.has(name)) {
      continue;
    }
    let manifestPath;
    try {
      manifestPath = fromRequire.resolve(`${name}/package.json`);
    } catch {
      continue;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const packageDir = dirname(manifestPath);
    visited.set(name, { manifest, packageDir });
    const childRequire = createRequire(manifestPath);
    for (const dep of Object.keys({
      ...manifest.dependencies,
      ...manifest.peerDependencies
    })) {
      if ((dep.startsWith("@univerjs/") || dep.startsWith("@univerjs-pro/")) && !visited.has(dep)) {
        queue.push({ name: dep, fromRequire: childRequire });
      }
    }
  }

  for (const [name, { manifest, packageDir }] of [...visited.entries()].sort()) {
    if (IGNORED_TRANSITIVE_PACKAGES.has(name)) {
      continue;
    }
    if (manifest.exports?.["./locale/*"] !== undefined && !includedLocales.has(name)) {
      failures.push(
        `render-preset missing locale pack for reachable SDK package ${name} (add to packages/render-preset/scripts/generate-content-locales.mjs)`
      );
    }
    const cssPath = resolve(packageDir, "lib/index.css");
    if (
      existsSync(cssPath) &&
      statSync(cssPath).size > 0 &&
      !stylesSource.includes(`"${name}/lib/index.css"`)
    ) {
      failures.push(
        `render-preset missing stylesheet import for reachable SDK package ${name}/lib/index.css (add to packages/render-preset/src/styles.css)`
      );
    }
  }
}
