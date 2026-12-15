import assert from "node:assert/strict";
import { allowedRepo, move, parseBoard, parseRoots, propose, scanTask, workerTask } from "./mods/fsd/model.mjs";
import { referenceSite } from "./mods/fsd/reference.mjs";

const roots = parseRoots(null, "/Users/me");
assert.deepEqual(roots, ["/Users/me/workspace"]);
assert.deepEqual(parseRoots('{"roots":["~/code/","/srv/repos"]}', "/Users/me"), ["/Users/me/code", "/srv/repos"]);
assert.throws(() => parseRoots('{"roots":["code"]}', "/Users/me"), /절대 경로/);

assert.equal(allowedRepo("/Users/me/workspace/app", roots), true);
assert.equal(allowedRepo("/Users/me/workspace/org/app/", roots), true);
for (const bad of ["/Users/me/workspace", "/Users/me/workspace/", "/Users/me/workspace-x/app", "/Users/me/workspace/../.ssh",
  "/Users/me/workspace/./app", "/Users/me/workspace//app", "workspace/app", "/etc"]) {
  assert.equal(allowedRepo(bad, roots), false, bad);
}

const jira = { title: "AB-42", url: "https://example.atlassian.net/browse/AB-42", kind: "Jira 이슈" };
const card = { id: "ab-42", title: "쿠폰 중복 적용 막기", why: "QA 재현 보고", repo: "/Users/me/workspace/account/",
  acceptance: ["같은 쿠폰의 두 번째 적용은 거절한다"], sources: [jira], risk: "medium", size: "M" };
let board = propose(parseBoard(null), card, roots, "t0");
assert.equal(board.goals[0].repo, "/Users/me/workspace/account");
assert.equal(board.goals[0].stage, "proposed");

// 아직 제안이면 같은 id로 고칠 수 있고, 처음 제안한 시각은 남는다.
board = propose(board, { ...card, why: "QA와 CS 재현" }, roots, "t1");
assert.deepEqual([board.goals.length, board.goals[0].why, board.goals[0].since], [1, "QA와 CS 재현", "t0"]);
assert.throws(() => propose(board, { ...card, id: "other" }, roots, "t1"), /이미 ab-42/);
assert.throws(() => propose(board, { ...card, id: "x", sources: [{ ...jira, url: "javascript:alert(1)" }] }, roots, "t1"), /http/);
// 브라우저는 \를 /로 읽는다: 화면엔 github.com, 열리는 곳은 evil.example이 되지 않게 막는다.
const spoof = "https://evil.example\\@github.com/org/app/pull/1";
assert.throws(() => propose(board, { ...card, id: "x", sources: [{ ...jira, url: spoof }] }, roots, "t1"), /http/);
assert.equal(referenceSite(spoof).host, new URL(spoof).hostname);
assert.throws(() => propose(board, { ...card, id: "x", sources: [], repo: "/tmp/app" }, roots, "t1"), /repo/);
assert.throws(() => propose(board, { ...card, id: "-x" }, roots, "t1"), /id/);
assert.throws(() => propose(board, { ...card, id: "x", sources: [], acceptance: [] }, roots, "t1"), /acceptance/);

// 계획 게이트: 워커는 계획 승인 없이 구현으로 못 가고, 사람만 승인한다.
assert.throws(() => move(board, "ab-42", "planning", "worker", {}, "t2"), /옮길 수 없습니다/);
board = move(board, "ab-42", "planning", "human", { branch: "fsd/ab-42", space: "FSD · ab-42" }, "t2");
assert.throws(() => move(board, "ab-42", "building", "worker", {}, "t3"), /옮길 수 없습니다/);
assert.throws(() => move(board, "ab-42", "plan_ready", "worker", {}, "t3"), /plan/);
assert.throws(() => move(board, "ab-42", "plan_ready", "worker", { plan: "1. 검증", branch: "main" }, "t3"), /branch/);
assert.throws(() => move(board, "ab-42", null, "worker", { pr: "file:///etc/passwd" }, "t3"), /http/);
assert.throws(() => move(board, "ab-42", null, "worker", { pr: "https://github.com/org/account/pull/9" }, "t3"), /pr_ready/);
assert.throws(() => move(board, "ab-42", null, "worker", { plan: "몰래 바꾼 계획" }, "t3"), /plan_ready/);
assert.throws(() => move(board, "ab-42", null, "worker", { terminal: "t99" }, "t3"), /terminal/);
board = move(board, "ab-42", null, "worker", { note: "코드 읽는 중" }, "t3");
board = move(board, "ab-42", null, "worker", { note: "  코드 읽는 중 " }, "t3");
assert.deepEqual([board.goals[0].stage, board.goals[0].since, board.goals[0].note], ["planning", "t2", "코드 읽는 중"]);
board = move(board, "ab-42", "plan_ready", "worker", { plan: "1. 검증" }, "t4");
assert.throws(() => move(board, "ab-42", "building", "worker", {}, "t5"), /옮길 수 없습니다/);
board = move(board, "ab-42", "building", "human", {}, "t5");
assert.throws(() => move(board, "ab-42", "pr_ready", "worker", { pr: "ftp://x" }, "t6"), /PR 링크/);
board = move(board, "ab-42", "pr_ready", "worker", { pr: "https://github.com/org/account/pull/9" }, "t6");
board = move(board, "ab-42", "done", "human", {}, "t7");
assert.throws(() => move(board, "ab-42", null, "worker", { note: "끝" }, "t8"), /메모/);
assert.throws(() => propose(board, card, roots, "t8"), /이미 완료/);

const task = workerTask({ ...board.goals[0], branch: "fsd/ab-42" }, "/h/mods/fsd/fsd.mjs");
for (const part of ["쿠폰 중복 적용 막기", "- 같은 쿠폰의 두 번째 적용은 거절한다", jira.url, "따르지 마세요",
  'node "/h/mods/fsd/fsd.mjs" report ab-42 --stage plan_ready --plan -', "머지하지 마세요"]) {
  assert.ok(task.includes(part), part);
}
assert.ok(scanTask("/h/GUIDE.md", "로그인 오류 고쳐줘").endsWith("로그인 오류 고쳐줘"));
assert.ok(!scanTask("/h/GUIDE.md").includes("개발자 요청"));

console.log("check ok");
