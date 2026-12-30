import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import webConfig from "../playwright.config";
import {
  buildRunMetadata,
  extractIssueRefs,
  flattenPlaywrightJsonReport,
  prepareE2EWebArtifact,
  renderE2eWebIndex
} from "../scripts/build-e2e-web-artifact.mjs";

test("the Web test server excludes locked Tauri build outputs on Windows", () => {
  const config = fs.readFileSync("vite.config.ts", "utf8");
  assert.match(config, /ignored:\s*\[\s*['"]\*\*\/src-tauri\/target\/\*\*['"]/);
});

test("E2E artifact index keeps issue references, source locations, start times, and videos", () => {
  const sourceContents = new Map([
    ["e2e/web/example.spec.ts", "// Issue #112\n// Issue #113\n"]
  ]);
  const report = {
    stats: { startTime: "2026-12-27T07:00:00.000Z" },
    suites: [
      {
        title: "Example E2E (#112)",
        file: "example.spec.ts",
        specs: [
          {
            id: "spec-1",
            title: "Issue #112: keeps the project stable",
            line: 19,
            tests: [
              {
                projectId: "chromium",
                projectName: "chromium",
                status: "expected",
                results: [
                  {
                    status: "passed",
                    retry: 0,
                    startTime: "2026-12-27T07:00:02.000Z",
                    duration: 1234,
                    attachments: [
                      {
                        name: "video",
                        contentType: "video/webm",
                        path: "/home/runner/work/bas-creater/bas-creater/test-results/web/example-chromium/video.webm"
                      }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  };

  assert.deepEqual(extractIssueRefs("Issue #112 and (#7), but not #00a1d6 or numeric color #112233"), [7, 112]);
  const [row] = flattenPlaywrightJsonReport(report, { sourceContents });
  assert.equal(row.file, "e2e/web/example.spec.ts");
  assert.equal(row.line, 19);
  assert.deepEqual(row.issueRefs, [112, 113]);
  assert.equal(row.startTime, "2026-12-27T07:00:02.000Z");
  assert.equal(row.video, "test-results/web/example-chromium/video.webm");

  const metadata = buildRunMetadata({
    env: {
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "Kvxin/bas-creater",
      GITHUB_RUN_ID: "52072178202",
      GITHUB_SHA: "abcdef1234567890",
      GITHUB_WORKFLOW: "CI",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REF_NAME: "256/merge"
    },
    event: {
      pull_request: {
        number: 256,
        title: "feat: improve E2E artifacts",
        head: { ref: "feat/e2e-artifact-index" }
      }
    },
    stats: report.stats
  });
  const html = renderE2eWebIndex({ schemaVersion: 1, metadata, tests: [row], reportAvailable: true });
  assert.match(html, /Web E2E 测试索引/);
  assert.match(html, /开始时间/);
  assert.match(html, /playwright-report\/web\/index\.html/);
  assert.match(html, /e2e\/web\/example\.spec\.ts/);
  assert.match(html, /test-results\/web\/example-chromium\/video\.webm/);
  assert.match(html, /pullRequestNumber\":256/);
});

test("Web E2E uses two workers in CI and one locally, preserving order within files and full recordings", () => {
  assert.equal(webConfig.workers, process.env.CI ? 2 : 1);
  assert.equal(webConfig.fullyParallel, false);
  assert.deepEqual(webConfig.use?.video, { mode: "on", size: { width: 1440, height: 900 } });
});

test("CI prepares one root artifact with the report, source, and JSON metadata", () => {
  const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const config = fs.readFileSync("playwright.config.ts", "utf8");
  // The combined suite has over twice the original 52 recorded scenarios. Keep the
  // workflow budget separate from Playwright's per-test failure timeout.
  const webJob = workflow.split("\n  e2e-web:")[1]?.split(/\n  [\w-]+:/)[0];
  const minutes = Number(webJob?.match(/timeout-minutes:\s*(\d+)/)?.[1]);
  assert.ok(minutes >= 30, `Web job budget (${minutes} min) must include Chromium setup and video upload`);
  assert.match(workflow, /node scripts\/build-e2e-web-artifact\.mjs/);
  assert.match(workflow, /path:\s*e2e-web-artifact\/?/);
  assert.match(config, /\["json",\s*\{\s*outputFile:\s*"test-results\/web\/results\.json"/);
});

test("artifact preparation copies the index, report, raw video, and Web source into one root", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "danmakucut-e2e-artifact-"));
  try {
    const reportDirectory = path.join(rootDir, "playwright-report", "web");
    const resultsRoot = path.join(rootDir, "test-results", "web");
    const resultsDirectory = path.join(resultsRoot, "example-chromium");
    const sourceDirectory = path.join(rootDir, "e2e", "web");
    fs.mkdirSync(reportDirectory, { recursive: true });
    fs.mkdirSync(resultsDirectory, { recursive: true });
    fs.mkdirSync(sourceDirectory, { recursive: true });
    fs.writeFileSync(path.join(resultsRoot, "results.json"), JSON.stringify({
      stats: { startTime: "2026-12-27T07:00:00.000Z" },
      suites: [{
        title: "Example (#112)",
        file: "e2e/web/example.spec.ts",
        specs: [{
          id: "example",
          title: "Issue #112: example",
          line: 1,
          tests: [{
            projectId: "chromium",
            projectName: "chromium",
            status: "expected",
            results: [{
              status: "passed",
              retry: 0,
              startTime: "2026-12-27T07:00:01.000Z",
              duration: 100,
              attachments: [{
                name: "video",
                contentType: "video/webm",
                path: path.join(resultsDirectory, "video.webm")
              }]
            }]
          }]
        }]
      }]
    }), "utf8");
    fs.writeFileSync(path.join(reportDirectory, "index.html"), "playwright report", "utf8");
    fs.writeFileSync(path.join(resultsDirectory, "video.webm"), "video", "utf8");
    fs.writeFileSync(path.join(sourceDirectory, "example.spec.ts"), "// Issue #112\n", "utf8");
    fs.writeFileSync(path.join(rootDir, "playwright.config.ts"), "export default {};\n", "utf8");

    const outputDir = path.join(rootDir, "e2e-web-artifact");
    const manifest = prepareE2EWebArtifact({ rootDir, outputDir });
    assert.equal(manifest.tests.length, 1);
    assert.ok(fs.existsSync(path.join(outputDir, "index.html")));
    assert.ok(fs.existsSync(path.join(outputDir, "playwright-report", "web", "index.html")));
    assert.ok(fs.existsSync(path.join(outputDir, "test-results", "web", "example-chromium", "video.webm")));
    assert.ok(fs.existsSync(path.join(outputDir, "e2e", "web", "example.spec.ts")));
    assert.ok(fs.existsSync(path.join(outputDir, "manifest.json")));
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
