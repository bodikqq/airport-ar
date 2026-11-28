#!/usr/bin/env node

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const args = process.argv.slice(2);
const distFlagIndex = args.indexOf("--dist");
if (distFlagIndex !== -1 && args[distFlagIndex + 1] === undefined) {
  console.error("[check-public-build] --dist requires a directory path.");
  process.exit(1);
}

const distDirectory = path.resolve(
  projectRoot,
  distFlagIndex === -1 ? path.join("web", "dist") : args[distFlagIndex + 1],
);

const textExtensions = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".map",
  ".mjs",
  ".svg",
  ".txt",
  ".xml",
]);

const markers = [
  {
    name: "server-only environment variable",
    pattern:
      /\b(?:AEROLENS_(?:LLM|STT)_API_KEY|AEROLENS_API_PROXY_TARGET|PERUN_[A-Z0-9_]+|TCODEX_[A-Z0-9_]+)\b/g,
  },
  {
    name: "private bridge marker",
    pattern: /\b(?:PERUN|TCODEX)\b/gi,
  },
  {
    name: "assigned credential",
    pattern:
      /\b(?:api[_-]?key|client[_-]?secret|secret[_-]?key|access[_-]?token|auth[_-]?token|password)\b\s*[:=]\s*(?:"[^"]{8,}"|'[^']{8,}'|`[^`]{8,}`)/gi,
  },
  {
    name: "provider API key",
    pattern:
      /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  },
  {
    name: "bearer credential",
    pattern: /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/-]{12,}/gi,
  },
  {
    name: "private local path",
    pattern: /(?:\b[A-Za-z]:\\Users\\[^\\\s]+|\/home\/[^/\s]+|\/Users\/[^/\s]+)/g,
  },
];

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(entryPath)));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  return files;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let position = 0; position < index; position += 1) {
    if (text.charCodeAt(position) === 10) {
      line += 1;
    }
  }
  return line;
}

export async function scanPublicDirectory(directory) {
  let outputStats;
  try {
    outputStats = await stat(directory);
  } catch {
    throw new Error(
      `Public output is missing at ${path.relative(projectRoot, directory)}. Run \`npm run build\` first.`,
    );
  }

  if (!outputStats.isDirectory()) {
    throw new Error(
      `Public output path is not a directory: ${path.relative(projectRoot, directory)}.`,
    );
  }

  let files;
  try {
    files = await collectFiles(directory);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not read public output: ${message}`,
    );
  }

  const inspectableFiles = files.filter((file) =>
    textExtensions.has(path.extname(file).toLowerCase()),
  );
  if (inspectableFiles.length === 0) {
    throw new Error(
      "No inspectable public text assets were found.",
    );
  }

  const findings = [];
  for (const file of inspectableFiles) {
    let contents;
    try {
      contents = await readFile(file, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not read ${path.relative(projectRoot, file)}: ${message}`,
      );
    }

    for (const marker of markers) {
      const matcher = new RegExp(marker.pattern.source, marker.pattern.flags);
      for (const match of contents.matchAll(matcher)) {
        if (match.index === undefined) {
          continue;
        }
        findings.push({
          file: path.relative(projectRoot, file),
          line: lineNumberAt(contents, match.index),
          name: marker.name,
        });
      }
    }
  }

  return {
    findings,
    inspectableFiles: inspectableFiles.map((file) =>
      path.relative(projectRoot, file),
    ),
  };
}

async function main() {
  let result;
  try {
    result = await scanPublicDirectory(distDirectory);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[check-public-build] ${message}`);
    process.exit(1);
  }

  if (result.findings.length > 0) {
    for (const finding of result.findings) {
      console.error(
        `[check-public-build] ${finding.file}:${finding.line} ${finding.name}`,
      );
    }
    console.error(
      `[check-public-build] Refusing public output with ${result.findings.length} private-config or secret marker finding(s).`,
    );
    process.exit(1);
  }

  console.log(
    `[check-public-build] Scanned ${result.inspectableFiles.length} public asset(s); no private-config or secret markers found.`,
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
