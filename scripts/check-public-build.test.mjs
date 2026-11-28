import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { scanPublicDirectory } from "./check-public-build.mjs";

const temporaryDirectories = [];

async function createOutput(files) {
  const directory = await mkdtemp(path.join(tmpdir(), "aerolens-public-check-"));
  temporaryDirectories.push(directory);

  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(directory, relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, contents, "utf8");
  }

  return directory;
}

after(async () => {
  await Promise.all(
    temporaryDirectories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

test("accepts documented non-secret text without matching help desk IDs", async () => {
  const directory = await createOutput({
    "index.html":
      "<p>help-desk-node uses POST /api/v1/assistant/chat and shows synthetic data.</p>",
    "assets/app.js":
      'const message = "Backend unavailable; static contract fixture displayed";',
  });

  const result = await scanPublicDirectory(directory);
  assert.equal(result.findings.length, 0);
  assert.equal(result.inspectableFiles.length, 2);
});

test("rejects assigned provider credentials in nested public assets", async () => {
  const fakeKey = ["sk", "proj", "not-a-real-key-000000000000"].join("-");
  const directory = await createOutput({
    "assets/app.js": `const apiKey = "${fakeKey}";`,
  });

  const result = await scanPublicDirectory(directory);
  const providerFinding = result.findings.find(
    (finding) => finding.name === "provider API key",
  );
  assert.ok(providerFinding);
  assert.ok(providerFinding.file.endsWith(path.join("assets", "app.js")));
  assert.equal(providerFinding.line, 1);
});

test("reports a missing public build with a local build instruction", async () => {
  const missingDirectory = path.join(
    tmpdir(),
    `aerolens-missing-public-output-${process.pid}`,
  );

  await assert.rejects(scanPublicDirectory(missingDirectory), (error) => {
    assert.match(error.message, /Public output is missing/);
    assert.match(error.message, /npm run build/);
    return true;
  });
});
