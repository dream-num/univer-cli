import { Command } from "commander";
import {
  SkillError,
  type SkillFile,
  type SkillFilesSnapshot,
  type SkillLibrary,
  type SkillMetadata,
  type SkillSnapshot,
} from "./library.js";

interface OutputOptions {
  readonly json?: boolean;
}

interface GetOptions extends OutputOptions {
  readonly all?: boolean;
  readonly full?: boolean;
}

export function createSkillsCommand(library: SkillLibrary): Command {
  const command = new Command("skills")
    .description("Inspect installed operational Skills")
    .option("--json", "write structured JSON")
    .action(async () => {
      await listSkills(command, library, command.opts<OutputOptions>());
    });

  const list = command
    .command("list")
    .description("List installed operational Skills")
    .option("--json", "write structured JSON")
    .action(async () => {
      await listSkills(list, library, list.optsWithGlobals<OutputOptions>());
    });

  const get = command
    .command("get")
    .description("Read an installed Skill or selected reference/template files")
    .argument("[name]", "Skill name")
    .argument("[files...]", "Supplemental files to read (e.g. references/charts.md)")
    .option("--all", "read every runtime Skill")
    .option("--full", "include all references and templates")
    .option("--json", "write structured JSON")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  univer skills get sheet",
        "  univer skills get sheet references/charts.md",
        "  univer skills get sheet references/tables.md references/slicers-and-timelines.md",
        "  univer skills get sheet --full",
      ].join("\n"),
    )
    .action(async (name: string | undefined, files: string[]) => {
      const options = get.optsWithGlobals<GetOptions>();
      if (options.all === true && name !== undefined) {
        fail(
          get,
          codedError("SKILL_INVALID_SELECTION", "skills get accepts either <name> or --all."),
        );
      }
      if (options.all !== true && name === undefined) {
        fail(get, codedError("SKILL_INVALID_SELECTION", "skills get requires <name> or --all."));
      }
      if (files.length > 0 && (options.all === true || options.full === true)) {
        fail(
          get,
          codedError(
            "SKILL_INVALID_SELECTION",
            "skills get <name> <files...> cannot be combined with --all or --full.",
          ),
        );
      }
      if (files.length > 0) {
        const selected = await execute(
          get,
          async () => await library.readFiles({ name: name!, paths: files }),
        );
        writeOutput(get, options, selectedFilesOutput(selected), renderSelectedFiles(selected));
        return;
      }
      const names = options.all === true ? library.names : [name!];
      const skills = await execute(
        get,
        async () =>
          await Promise.all(
            names.map(
              async (selected) =>
                await library.read({ full: options.full === true, name: selected }),
            ),
          ),
      );
      writeOutput(get, options, { skills: skills.map(skillOutput) }, renderSnapshots(skills));
    });

  const path = command
    .command("path")
    .description("Show installed Skill resource paths")
    .argument("[name]", "Skill name")
    .option("--json", "write structured JSON")
    .action(async (name: string | undefined) => {
      const options = path.optsWithGlobals<OutputOptions>();
      if (name === undefined) {
        writeOutput(path, options, { paths: [library.root] }, library.root);
        return;
      }
      const snapshot = await execute(path, async () => await library.read({ name }));
      writeOutput(
        path,
        options,
        { name: snapshot.metadata.name, path: snapshot.directory },
        snapshot.directory,
      );
    });

  return command;
}

async function listSkills(
  command: Command,
  library: SkillLibrary,
  options: OutputOptions,
): Promise<void> {
  const skills = await execute(command, async () => await library.list());
  writeOutput(command, options, { skills }, renderList(skills));
}

async function execute<Result>(
  command: Command,
  operation: () => Promise<Result>,
): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof SkillError || isCodedError(error)) fail(command, error);
    throw error;
  }
}

function fail(command: Command, error: Error & { readonly code: string }): never {
  command.error(`${error.code}: ${error.message}`, { code: "skills.failed", exitCode: 1 });
}

function writeOutput(command: Command, options: OutputOptions, value: unknown, text: string): void {
  command.configureOutput().writeOut?.(`${options.json === true ? JSON.stringify(value) : text}\n`);
}

function renderList(skills: readonly SkillMetadata[]): string {
  return skills.map((skill) => `${skill.name}\t${skill.description}`).join("\n");
}

function renderSnapshots(skills: readonly SkillSnapshot[]): string {
  return skills.map(renderSnapshot).join("\n\n---\n\n");
}

function renderSnapshot(skill: SkillSnapshot): string {
  if (skill.files === undefined || skill.files.length === 0) return skill.content.trimEnd();
  return [
    skill.content.trimEnd(),
    ...skill.files.map((file) => `\n--- ${file.path} ---\n\n${file.content.trimEnd()}`),
  ].join("\n");
}

function renderSelectedFiles(snapshot: SkillFilesSnapshot): string {
  if (snapshot.files.length === 1) return snapshot.files[0]!.content.trimEnd();
  return snapshot.files
    .map((file: SkillFile) => `--- ${file.path} ---\n\n${file.content.trimEnd()}`)
    .join("\n\n");
}

function selectedFilesOutput(snapshot: SkillFilesSnapshot): object {
  return {
    files: snapshot.files,
    name: snapshot.metadata.name,
  };
}

function skillOutput(skill: SkillSnapshot): object {
  return {
    content: skill.content,
    ...(skill.files === undefined ? {} : { files: skill.files }),
    name: skill.metadata.name,
  };
}

function codedError(code: string, message: string): Error & { readonly code: string } {
  return Object.assign(new Error(message), { code });
}

function isCodedError(error: unknown): error is Error & { readonly code: string } {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}
