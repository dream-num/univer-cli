import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_DIR = resolve(ROOT, "src/core/locales/generated");
const CHECK = process.argv.includes("--check");
const LOCALES = [
  ["en-US", "EN_US"],
  ["fr-FR", "FR_FR"],
  ["zh-CN", "ZH_CN"],
  ["ru-RU", "RU_RU"],
  ["zh-TW", "ZH_TW"],
  ["zh-HK", "ZH_HK"],
  ["vi-VN", "VI_VN"],
  ["ja-JP", "JA_JP"],
  ["ko-KR", "KO_KR"],
  ["es-ES", "ES_ES"],
  ["ca-ES", "CA_ES"],
  ["sk-SK", "SK_SK"],
  ["pt-BR", "PT_BR"],
  ["de-DE", "DE_DE"],
  ["it-IT", "IT_IT"],
  ["id-ID", "ID_ID"],
  ["pl-PL", "PL_PL"]
];

function localeModule(tag) {
  return `import basesHistoryUI from "@univerjs-pro/bases-history-ui/locale/${tag}";\nimport boardsHistoryUI from "@univerjs-pro/boards-history-ui/locale/${tag}";\nimport collaborationClient from "@univerjs-pro/collaboration-client/locale/${tag}";\nimport collaborationClientUI from "@univerjs-pro/collaboration-client-ui/locale/${tag}";\nimport docsHistoryUI from "@univerjs-pro/docs-history-ui/locale/${tag}";\nimport editHistoryUI from "@univerjs-pro/edit-history-ui/locale/${tag}";\nimport sheetsHistoryUI from "@univerjs-pro/sheets-history-ui/locale/${tag}";\nimport slidesHistoryUI from "@univerjs-pro/slides-history-ui/locale/${tag}";\nimport { loadContentLocale, mergeLocalePacks } from "@univer/render-preset";\nimport type { ILanguagePack } from "@univerjs/core";\n\nexport default async function loadLocale(): Promise<ILanguagePack> {\n  const content = await loadContentLocale("${tag}");\n  return mergeLocalePacks([\n    content,\n    collaborationClient,\n    collaborationClientUI,\n    editHistoryUI,\n    sheetsHistoryUI,\n    docsHistoryUI,\n    slidesHistoryUI,\n    basesHistoryUI,\n    boardsHistoryUI\n  ]);\n}\n`;
}

function loaderModule() {
  const loaders = LOCALES.map(
    ([tag, sdkLocale]) =>
      `  [LocaleType.${sdkLocale}]: () => import("./${tag}.js").then(({ default: load }) => load())`
  ).join(",\n");
  return `import { LocaleType, type ILanguagePack } from "@univerjs/core";\n\nconst loaders: Partial<Record<LocaleType, () => Promise<ILanguagePack>>> = {\n${loaders}\n};\n\nconst cache = new Map<LocaleType, Promise<ILanguagePack>>();\n\nexport function loadViewerLocale(locale: LocaleType): Promise<ILanguagePack> {\n  const cached = cache.get(locale);\n  if (cached !== undefined) {\n    return cached;\n  }\n  const loader = loaders[locale];\n  if (loader === undefined) {\n    return Promise.reject(new Error(\`Unsupported Gateway Viewer locale: \${locale}\`));\n  }\n  const pending = loader().catch((error: unknown) => {\n    cache.delete(locale);\n    throw error;\n  });\n  cache.set(locale, pending);\n  return pending;\n}\n`;
}

function emit(relativePath, content) {
  const outputPath = resolve(OUTPUT_DIR, relativePath);
  if (CHECK) {
    let current = "";
    try {
      current = readFileSync(outputPath, "utf8");
    } catch {
      // Report the same freshness error as changed generated content.
    }
    if (current !== content) {
      throw new Error(`Generated viewer locale file is stale: ${outputPath}`);
    }
    return;
  }
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content);
}

for (const [tag] of LOCALES) {
  emit(`${tag}.ts`, localeModule(tag));
}
emit("load.ts", loaderModule());

console.log(`${CHECK ? "Verified" : "Generated"} ${LOCALES.length} viewer locale modules.`);
