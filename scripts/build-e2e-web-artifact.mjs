import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPORT_DIRECTORY = path.join("playwright-report", "web");
const RESULTS_DIRECTORY = path.join("test-results", "web");
const SOURCE_DIRECTORY = path.join("e2e", "web");
const RESULTS_DIRECTORY_MARKER = "test-results/web/";
const SOURCE_DIRECTORY_MARKER = "e2e/web/";
const ARTIFACT_DIRECTORY = "e2e-web-artifact";
const POSIX_SEPARATOR = "/";

const toPosixPath = (value) => String(value).replaceAll("\\", POSIX_SEPARATOR);

const relativePosixPath = (rootDir, filePath) => toPosixPath(path.relative(rootDir, filePath));

const readJsonFile = (filePath) => {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
};

const readEventPayload = (eventPath) => (eventPath ? readJsonFile(eventPath) : null);

const walkFiles = (directory) => {
  if (!fs.existsSync(directory)) return [];
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(entryPath));
    else if (entry.isFile()) files.push(entryPath);
  }
  return files;
};

const readSourceFiles = (rootDir) => {
  const sourceRoot = path.join(rootDir, SOURCE_DIRECTORY);
  const sourceContents = new Map();
  for (const filePath of walkFiles(sourceRoot)) {
    const relativePath = relativePosixPath(rootDir, filePath);
    sourceContents.set(relativePath, fs.readFileSync(filePath, "utf8"));
  }
  return sourceContents;
};

export const extractIssueRefs = (value) => {
  const refs = new Set();
  for (const match of String(value ?? "").matchAll(/#(\d+)\b/g)) {
    if (match[1].length === 6) continue;
    refs.add(Number(match[1]));
  }
  return [...refs].sort((a, b) => a - b);
};

const sourcePathFromLocation = (filePath) => {
  const normalized = toPosixPath(filePath ?? "");
  const marker = SOURCE_DIRECTORY_MARKER;
  const markerIndex = normalized.lastIndexOf(marker);
  return markerIndex >= 0 ? normalized.slice(markerIndex) : normalized;
};

const resolveSourcePath = (filePath, sourceContents) => {
  const candidate = sourcePathFromLocation(filePath);
  if (sourceContents.has(candidate)) return candidate;
  const normalized = toPosixPath(filePath ?? "");
  const fileName = path.posix.basename(normalized);
  const matchingPath = [...sourceContents.keys()].find((sourcePath) => path.posix.basename(sourcePath) === fileName);
  return matchingPath ?? candidate;
};

const artifactPathFromAttachment = (attachmentPath) => {
  const normalized = toPosixPath(attachmentPath ?? "");
  const marker = RESULTS_DIRECTORY_MARKER;
  const markerIndex = normalized.lastIndexOf(marker);
  if (markerIndex >= 0) return normalized.slice(markerIndex);
  return normalized.startsWith(`${RESULTS_DIRECTORY}/`) ? normalized : "";
};

const normalizeResultStatus = (testStatus, resultStatus) => {
  if (testStatus === "flaky") return "flaky";
  if (testStatus === "skipped" || testStatus === "disabled") return "skipped";
  if (resultStatus === "passed") return "passed";
  if (resultStatus === "skipped") return "skipped";
  if (resultStatus === "failed" || resultStatus === "timedOut" || resultStatus === "interrupted") return "failed";
  return "unknown";
};

const videoAttachmentPath = (attachments) => {
  const video = (attachments ?? []).find(
    (attachment) => attachment.name === "video" || String(attachment.contentType ?? "").startsWith("video/")
  );
  return artifactPathFromAttachment(video?.path);
};

const flattenSuite = (suite, sourceContents, rows, parentTitles = [], inheritedFile = "") => {
  const suiteTitles = suite.title ? [...parentTitles, suite.title] : parentTitles;
  const suiteFile = resolveSourcePath(suite.file || inheritedFile, sourceContents);

  for (const spec of suite.specs ?? []) {
    const sourcePath = resolveSourcePath(spec.file || suiteFile, sourceContents);
    const sourceText = sourceContents.get(sourcePath) ?? "";
    const titles = [...suiteTitles, spec.title].filter(Boolean);
    const issueRefs = extractIssueRefs(`${titles.join("\n")}\n${sourceText}`);
    for (const test of spec.tests ?? []) {
      const results = test.results?.length ? test.results : [null];
      results.forEach((result, attemptIndex) => {
        rows.push({
          id: `${test.projectId ?? "project"}:${spec.id ?? spec.title}:${attemptIndex}`,
          file: sourcePath,
          line: spec.line ?? 0,
          suite: suiteTitles.join(" › "),
          title: spec.title,
          project: test.projectName ?? "",
          status: normalizeResultStatus(test.status, result?.status),
          retry: result?.retry ?? attemptIndex,
          startTime: result?.startTime ?? null,
          duration: Number.isFinite(result?.duration) ? result.duration : 0,
          issueRefs,
          video: videoAttachmentPath(result?.attachments)
        });
      });
    }
  }

  for (const childSuite of suite.suites ?? []) flattenSuite(childSuite, sourceContents, rows, suiteTitles, suiteFile);
};

export const flattenPlaywrightJsonReport = (report, { sourceContents = new Map() } = {}) => {
  const rows = [];
  for (const suite of report?.suites ?? []) flattenSuite(suite, sourceContents, rows);
  return rows;
};

/**
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {{ pull_request?: { number: number, title: string, head: { ref: string } } } | null} [options.event]
 * @param {{ startTime: string } | null} [options.stats]
 */
export const buildRunMetadata = ({ env = process.env, event = null, stats = null } = {}) => {
  const serverUrl = String(env.GITHUB_SERVER_URL || "https://github.com").replace(/\/$/, "");
  const repository = String(env.GITHUB_REPOSITORY || "");
  const runId = String(env.GITHUB_RUN_ID || "");
  const sha = String(env.GITHUB_SHA || "");
  const pullRequest = event?.pull_request;
  const pullRequestNumber = Number.isInteger(pullRequest?.number) ? pullRequest.number : null;
  return {
    repository,
    workflow: String(env.GITHUB_WORKFLOW || "Web E2E (Playwright)"),
    eventName: String(env.GITHUB_EVENT_NAME || ""),
    refName: String(env.GITHUB_REF_NAME || ""),
    headBranch: String(pullRequest?.head?.ref || env.GITHUB_REF_NAME || ""),
    sha,
    shortSha: sha.slice(0, 12),
    runId,
    runUrl: repository && runId ? `${serverUrl}/${repository}/actions/runs/${runId}` : "",
    commitUrl: repository && sha ? `${serverUrl}/${repository}/commit/${sha}` : "",
    pullRequestNumber,
    pullRequestTitle: String(pullRequest?.title || ""),
    pullRequestUrl:
      repository && pullRequestNumber ? `${serverUrl}/${repository}/pull/${pullRequestNumber}` : "",
    startedAt: String(stats?.startTime || "")
  };
};

const escapeHtml = (value) =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const buildReadme = (manifest) => {
  const metadata = manifest.metadata;
  const runLine = metadata.runUrl ? `[Actions 运行记录](${metadata.runUrl})` : "Actions 运行记录未提供";
  const prLine = metadata.pullRequestNumber
    ? `当前 PR #${metadata.pullRequestNumber} ${metadata.pullRequestTitle || ""}`.trim()
    : "当前运行没有 PR 信息";
  return `# Web E2E 测试产物

打开根目录的 \`index.html\`，可以按开始时间、状态、测试文件和 Issue/PR 编号筛选测试，并打开对应视频。

${prLine}

${runLine}

## 目录

- \`playwright-report/web/index.html\` 是 Playwright 原始 HTML 报告
- \`test-results/web/\` 保存每个测试尝试的原始 \`video.webm\`
- \`e2e/web/\` 保存本次提交中的 Web 测试源代码
- \`e2e/shared/\` 保存 Web 测试引用的公共夹具与辅助代码
- \`playwright.config.ts\` 保存本次运行使用的 Playwright 配置
`;
};

export const renderE2eWebIndex = (manifest) => {
  const serializedManifest = JSON.stringify(manifest).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Web E2E 测试索引</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    body { margin: 0; background: #f5f7fb; color: #182033; }
    main { max-width: 1500px; margin: 0 auto; padding: 28px; }
    header, .toolbar, .summary, .table-wrap { background: #fff; border: 1px solid #d9dfeb; border-radius: 12px; box-shadow: 0 3px 16px #13223812; }
    header { padding: 24px; }
    h1 { margin: 0 0 12px; font-size: 25px; }
    h2 { margin: 0; font-size: 17px; }
    p { margin: 6px 0; }
    .muted { color: #5f6b82; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-top: 18px; }
    .meta-card { padding: 12px; background: #f3f6fb; border-radius: 8px; }
    .meta-card strong { display: block; font-size: 12px; color: #5f6b82; margin-bottom: 5px; }
    a { color: #175cd3; }
    .toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; padding: 14px; margin-top: 18px; }
    input { flex: 1 1 300px; min-width: 220px; padding: 10px 12px; border: 1px solid #b8c2d5; border-radius: 8px; font: inherit; }
    button { padding: 8px 11px; border: 1px solid #b8c2d5; border-radius: 8px; background: #fff; color: inherit; cursor: pointer; font: inherit; }
    button[aria-pressed="true"] { background: #e8f0ff; border-color: #6d9cff; color: #0b4bb3; }
    .summary { display: flex; gap: 16px; flex-wrap: wrap; padding: 14px; margin-top: 18px; }
    .summary span { font-variant-numeric: tabular-nums; }
    .table-wrap { overflow: auto; margin-top: 18px; }
    table { width: 100%; border-collapse: collapse; min-width: 1120px; }
    th, td { padding: 12px 14px; border-bottom: 1px solid #e7ebf2; text-align: left; vertical-align: top; }
    th { position: sticky; top: 0; background: #f8faff; white-space: nowrap; }
    th button { border: 0; background: transparent; padding: 0; font-weight: 700; }
    .test-title { max-width: 540px; font-weight: 650; }
    .suite { margin-top: 4px; color: #68758c; font-size: 12px; }
    .status { display: inline-flex; padding: 3px 8px; border-radius: 999px; font-size: 12px; font-weight: 700; }
    .passed { background: #dcfce7; color: #166534; }
    .failed { background: #fee2e2; color: #991b1b; }
    .flaky { background: #fef3c7; color: #92400e; }
    .skipped, .unknown { background: #e5e7eb; color: #374151; }
    .refs { display: flex; flex-wrap: wrap; gap: 5px; }
    .ref { white-space: nowrap; }
    .empty { text-align: center; color: #68758c; padding: 34px; }
    @media (prefers-color-scheme: dark) {
      body { background: #111827; color: #e5e7eb; }
      header, .toolbar, .summary, .table-wrap { background: #172033; border-color: #334155; }
      .meta-card, th { background: #202b40; }
      .muted, .suite, .meta-card strong { color: #aab6cb; }
      input, button { background: #172033; color: #e5e7eb; border-color: #52627b; }
      button[aria-pressed="true"] { background: #1e3a66; border-color: #6d9cff; color: #cfe0ff; }
      th, td { border-color: #334155; }
      a { color: #9cc2ff; }
    }
  </style>
</head>
<body>
<main>
  <header>
    <h1>Web E2E 测试索引</h1>
    <p class="muted">这个页面对应当前下载的 Actions 产物。默认按开始时间从新到旧排列。</p>
    <p id="report-link"></p>
    <div class="meta" id="meta"></div>
  </header>
  <section class="toolbar" aria-label="测试筛选和排序">
    <input id="search" type="search" placeholder="搜索测试标题、文件名或 Issue/PR 编号">
    <span>状态</span>
    <button type="button" data-status="all" aria-pressed="true">全部</button>
    <button type="button" data-status="passed" aria-pressed="false">通过</button>
    <button type="button" data-status="failed" aria-pressed="false">失败</button>
    <button type="button" data-status="flaky" aria-pressed="false">重试后通过</button>
    <button type="button" data-status="skipped" aria-pressed="false">跳过</button>
    <span>排序</span>
    <button type="button" data-sort="startTime" aria-pressed="true">开始时间 ↓</button>
    <button type="button" data-sort="duration" aria-pressed="false">耗时 ↓</button>
    <button type="button" data-sort="file" aria-pressed="false">测试文件 A-Z</button>
    <button type="button" data-sort="title" aria-pressed="false">测试标题 A-Z</button>
  </section>
  <section class="summary" id="summary" aria-live="polite"></section>
  <section class="table-wrap">
    <table>
      <thead><tr>
        <th>状态</th><th>开始时间</th><th>测试文件</th><th>测试标题</th><th>关联 Issue/PR</th><th>耗时</th><th>视频</th>
      </tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </section>
</main>
<script>
const manifest = ${serializedManifest};
const statusLabels = { passed: "通过", failed: "失败", flaky: "重试后通过", skipped: "跳过", unknown: "未知" };
const statusFilterButtons = [...document.querySelectorAll("[data-status]")];
const sortButtons = [...document.querySelectorAll("[data-sort]")];
const searchInput = document.querySelector("#search");
const rowsElement = document.querySelector("#rows");
const summaryElement = document.querySelector("#summary");
const metaElement = document.querySelector("#meta");
const reportLinkElement = document.querySelector("#report-link");
let activeStatus = "all";
let sortKey = "startTime";
let sortDirection = -1;

reportLinkElement.innerHTML = manifest.reportAvailable
  ? '<a href="playwright-report/web/index.html">打开 Playwright 原始报告</a>'
  : '<span class="muted">本次运行没有生成 Playwright 原始报告</span>';

const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const formatDate = (value) => value ? new Date(value).toLocaleString() : "未记录";
const formatDuration = (value) => {
  const milliseconds = Number(value) || 0;
  if (milliseconds < 1000) return milliseconds + " ms";
  return (milliseconds / 1000).toFixed(1) + " s";
};
const formatStatus = (status) => statusLabels[status] || statusLabels.unknown;
const repositoryUrl = manifest.metadata.repository ? "https://github.com/" + manifest.metadata.repository : "";
const runLink = manifest.metadata.runUrl
  ? '<a href="' + escapeHtml(manifest.metadata.runUrl) + '" target="_blank" rel="noreferrer">打开运行记录</a>'
  : "未提供运行链接";
const prText = manifest.metadata.pullRequestNumber
  ? "PR #" + manifest.metadata.pullRequestNumber + (manifest.metadata.pullRequestTitle ? " · " + manifest.metadata.pullRequestTitle : "")
  : "没有 PR 信息";
metaElement.innerHTML = [
  ["当前运行", runLink],
  ["PR", escapeHtml(prText)],
  ["提交", manifest.metadata.commitUrl ? '<a href="' + escapeHtml(manifest.metadata.commitUrl) + '" target="_blank" rel="noreferrer">' + escapeHtml(manifest.metadata.shortSha || manifest.metadata.sha) + '</a>' : escapeHtml(manifest.metadata.shortSha || "未提供")],
  ["分支", escapeHtml(manifest.metadata.headBranch || manifest.metadata.refName || "未提供")],
  ["开始时间", escapeHtml(formatDate(manifest.metadata.startedAt))]
].map(([label, value]) => '<div class="meta-card"><strong>' + label + '</strong>' + value + '</div>').join("");

const sourceLink = (row) => {
  if (!row.file) return "未找到源文件";
  const line = row.line ? "#L" + row.line : "";
  return '<a href="' + escapeHtml(row.file + line) + '" target="_blank">' + escapeHtml(row.file + (row.line ? ":" + row.line : "")) + '</a>';
};
const refsHtml = (row) => {
  if (!row.issueRefs?.length) return '<span class="muted">未标注</span>';
  return '<div class="refs">' + row.issueRefs.map((ref) => {
    const href = repositoryUrl ? repositoryUrl + "/issues/" + ref : "";
    return href
      ? '<a class="ref" href="' + escapeHtml(href) + '" target="_blank" rel="noreferrer">#' + ref + '</a>'
      : '<span class="ref">#' + ref + '</span>';
  }).join("") + '</div>';
};
const videoHtml = (row) => row.video
  ? '<a href="' + escapeHtml(row.video) + '" target="_blank">播放 video.webm</a>'
  : '<span class="muted">未生成</span>';
const compareValues = (left, right) => {
  if (sortKey === "startTime") return (Date.parse(left.startTime || "") || 0) - (Date.parse(right.startTime || "") || 0);
  if (sortKey === "duration") return (left.duration || 0) - (right.duration || 0);
  return String(left[sortKey] || "").localeCompare(String(right[sortKey] || ""), "zh-CN");
};
const render = () => {
  const query = searchInput.value.trim().toLocaleLowerCase();
  const runSearchText = [
    manifest.metadata.pullRequestNumber ? "#" + manifest.metadata.pullRequestNumber : "",
    manifest.metadata.pullRequestTitle,
    manifest.metadata.runId,
    manifest.metadata.shortSha,
    manifest.metadata.headBranch
  ].join(" ").toLocaleLowerCase();
  const filtered = manifest.tests.filter((row) => {
    if (activeStatus !== "all" && row.status !== activeStatus) return false;
    if (!query) return true;
    const rowSearchText = [row.file, row.title, row.suite, ...(row.issueRefs || []).map((ref) => "#" + ref)]
      .join(" ").toLocaleLowerCase();
    return rowSearchText.includes(query) || runSearchText.includes(query);
  }).sort((left, right) => sortDirection * compareValues(left, right));
  summaryElement.innerHTML = '<span>显示 <strong>' + filtered.length + '</strong> / ' + manifest.tests.length + ' 条测试</span>'
    + '<span>通过 ' + manifest.tests.filter((row) => row.status === "passed").length + '</span>'
    + '<span>失败 ' + manifest.tests.filter((row) => row.status === "failed").length + '</span>'
    + '<span>视频 ' + manifest.tests.filter((row) => row.video).length + '</span>';
  rowsElement.innerHTML = filtered.length ? filtered.map((row) => '<tr>'
    + '<td><span class="status ' + escapeHtml(row.status) + '">' + escapeHtml(formatStatus(row.status)) + '</span>' + (row.retry ? '<div class="muted">第 ' + row.retry + ' 次重试</div>' : '') + '</td>'
    + '<td>' + escapeHtml(formatDate(row.startTime)) + '</td>'
    + '<td>' + sourceLink(row) + '</td>'
    + '<td><div class="test-title">' + escapeHtml(row.title) + '</div><div class="suite">' + escapeHtml(row.suite || row.project) + '</div></td>'
    + '<td>' + refsHtml(row) + '</td>'
    + '<td>' + escapeHtml(formatDuration(row.duration)) + '</td>'
    + '<td>' + videoHtml(row) + '</td>'
    + '</tr>').join("") : '<tr><td class="empty" colspan="7">没有符合条件的测试</td></tr>';
};
statusFilterButtons.forEach((button) => button.addEventListener("click", () => {
  activeStatus = button.dataset.status;
  statusFilterButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
  render();
}));
sortButtons.forEach((button) => button.addEventListener("click", () => {
  const nextKey = button.dataset.sort;
  if (sortKey === nextKey) sortDirection *= -1;
  else { sortKey = nextKey; sortDirection = nextKey === "file" || nextKey === "title" ? 1 : -1; }
  sortButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
  sortButtons.forEach((item) => { item.textContent = item.dataset.sort === sortKey ? item.textContent.replace(/[↑↓]$/, sortDirection > 0 ? "↑" : "↓") : item.textContent.replace(/[↑↓]$/, ""); });
  render();
}));
searchInput.addEventListener("input", render);
render();
</script>
</body>
</html>
`;
};

export const buildManifest = ({ report, sourceContents = new Map(), metadata = {} } = {}) => ({
  schemaVersion: 1,
  metadata,
  tests: flattenPlaywrightJsonReport(report, { sourceContents }),
  reportAvailable: Boolean(report)
});

const copyIfExists = (source, destination) => {
  if (!fs.existsSync(source)) return false;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  return true;
};

export const prepareE2EWebArtifact = ({ rootDir = process.cwd(), outputDir = path.join(rootDir, ARTIFACT_DIRECTORY), env = process.env } = {}) => {
  const reportDirectory = path.join(rootDir, REPORT_DIRECTORY);
  const report = readJsonFile(path.join(rootDir, RESULTS_DIRECTORY, "results.json"));
  const sourceContents = readSourceFiles(rootDir);
  const event = readEventPayload(env.GITHUB_EVENT_PATH);
  const metadata = buildRunMetadata({ env, event, stats: report?.stats });
  const manifest = buildManifest({ report, sourceContents, metadata });

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  copyIfExists(reportDirectory, path.join(outputDir, REPORT_DIRECTORY));
  copyIfExists(path.join(rootDir, RESULTS_DIRECTORY), path.join(outputDir, RESULTS_DIRECTORY));
  copyIfExists(path.join(rootDir, "e2e", "web"), path.join(outputDir, "e2e", "web"));
  copyIfExists(path.join(rootDir, "e2e", "shared"), path.join(outputDir, "e2e", "shared"));
  copyIfExists(path.join(rootDir, "playwright.config.ts"), path.join(outputDir, "playwright.config.ts"));
  fs.writeFileSync(path.join(outputDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(outputDir, "README.md"), buildReadme(manifest), "utf8");
  fs.writeFileSync(path.join(outputDir, "index.html"), renderE2eWebIndex(manifest), "utf8");
  return manifest;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = prepareE2EWebArtifact({
    rootDir: path.resolve(process.env.GITHUB_WORKSPACE || process.cwd())
  });
  console.log(`Prepared ${manifest.tests.length} Web E2E entries in ${ARTIFACT_DIRECTORY}/`);
}
