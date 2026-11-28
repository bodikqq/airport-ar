import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const pythonPath = resolve(
  root,
  ".venv",
  ...(isWindows ? ["Scripts", "python.exe"] : ["bin", "python"]),
);

if (!existsSync(pythonPath)) {
  console.error(
    [
      `AeroLens API could not find the project Python at ${pythonPath}.`,
      "Create the virtual environment and install the locked dependencies:",
      isWindows
        ? "  python -m venv .venv"
        : "  python3 -m venv .venv",
      isWindows
        ? "  .venv\\Scripts\\python.exe -m pip install -r backend\\requirements.lock.txt"
        : "  .venv/bin/python -m pip install -r backend/requirements.lock.txt",
    ].join("\n"),
  );
  process.exit(1);
}

const backendDir = resolve(root, "backend");
const envFile = resolve(root, ".env");
const args = [
  "-m",
  "uvicorn",
  "app.main:app",
  "--app-dir",
  backendDir,
  "--reload",
];

if (existsSync(envFile)) {
  args.push("--env-file", ".env");
}

args.push(...process.argv.slice(2));

const child = spawn(pythonPath, args, {
  cwd: root,
  stdio: "inherit",
  shell: false,
});

let shuttingDown = false;

function stopChild(signal) {
  if (shuttingDown || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  shuttingDown = true;
  try {
    child.kill(signal);
  } catch (error) {
    console.error(`Could not forward ${signal} to the API process: ${error}`);
    child.kill();
  }
}

process.once("SIGINT", () => stopChild("SIGINT"));
process.once("SIGTERM", () => stopChild("SIGTERM"));

child.once("error", (error) => {
  console.error(`AeroLens API failed to start: ${error.message}`);
  process.exitCode = 1;
});

child.once("exit", (code, signal) => {
  if (shuttingDown || signal !== null) {
    process.exitCode = 0;
    return;
  }
  process.exitCode = code ?? 1;
});
