import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ACTIVE, HOME_SPACE, configPath, enqueue, goalsPath, hookFields, move, orchestratorNote, parseBoard, parseJira, parseRoots } from "./model.mjs";

const usage = "node fsd.mjs add [JSON_FILE|-] | note TEXT | list | show ID | report ID [--stage plan_ready|pr_ready] [--plan FILE|-] [--pr URL] [--note TEXT] | hook ID";

async function readOptional(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// 부른 터미널이 든 스페이스. 목표를 넣는 add와 note는 오케스트레이터의 FSD 스페이스에서, 보고와 훅은 착수 때 만든
// 그 목표의 스페이스(FSD · <id>)에서만 받는다. 워커는 목표를 만들 수 없고, 오케스트레이터나 다른 워커는 계획이나
// PR 링크를 올려 게이트를 건너뛸 수 없다.
// ponytail: 셸을 쓰는 로컬 에이전트는 goals.json을 직접 고칠 수 있다. 그 경계는 Claude Code의 권한 확인이다.
function callerSpace() {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) throw new Error("워커의 Herdr 터미널에서 실행하세요(HC_TERMINAL_ID가 없습니다)");
  const state = JSON.parse(execFileSync("herdr-app", ["ls"], { encoding: "utf8", timeout: 5000 }));
  return (state.spaces ?? []).find((space) => (space.tabs ?? [])
    .some((tab) => (tab.terminals ?? []).some((pane) => pane.terminal === terminal)))?.name;
}

const readInput = (input) => (!input || input === "-" ? readStdin() : readFile(input, "utf8"));

// The mod writes goals.json with compare-and-swap; here: read, change, compare again, then rename.
// ponytail: a tiny race window remains between the compare and the rename; add a lock file if it ever bites.
async function update(path, change) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await readOptional(path);
    const board = change(parseBoard(raw));
    const temp = join(dirname(path), `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(board, null, 2), { flag: "wx", mode: 0o600 });
      if (await readOptional(path) === raw) {
        await rename(temp, path);
        return board;
      }
      await unlink(temp);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  throw new Error("goals.json이 계속 바뀌고 있습니다. 다시 시도하세요");
}

try {
  const { values, positionals: [action, id, ...extra] } = parseArgs({
    allowPositionals: true,
    options: { stage: { type: "string" }, plan: { type: "string" }, pr: { type: "string" }, note: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  const reportFlags = ["stage", "plan", "pr", "note"].some((key) => values[key] !== undefined);
  if (values.help) {
    console.log(usage);
  } else {
    const valid = !extra.length && (action === "report" || !reportFlags) && (action === "add"
      || (action === "list" && id === undefined) || (["note", "show", "report", "hook"].includes(action) && id));
    if (!valid) throw new Error(usage);
    const home = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
    const path = goalsPath(home);
    const now = new Date().toISOString();
    if (action === "list") {
      const { goals } = parseBoard(await readOptional(path));
      console.log(JSON.stringify(goals.map(({ id, stage, title, repo, since, sources, reason }) =>
        ({ id, stage, title, repo, since, sources: sources?.map((source) => source.url), reason })), null, 2));
    } else if (action === "show") {
      const goal = parseBoard(await readOptional(path)).goals.find((g) => g.id === id);
      if (!goal) throw new Error(`${id}: 없는 목표입니다`);
      console.log(JSON.stringify(goal, null, 2));
    } else if (action === "add" || action === "note") {
      if (callerSpace() !== HOME_SPACE) throw new Error(`${action}: ${HOME_SPACE} 스페이스의 오케스트레이터 터미널에서만 실행할 수 있습니다`);
      if (action === "note") {
        await update(path, (board) => orchestratorNote(board, id, now));
      } else {
        const input = JSON.parse(await readInput(id));
        const config = await readOptional(configPath(home));
        const roots = parseRoots(config, homedir());
        await update(path, (board) => enqueue(board, input, roots, now, parseJira(config)));
        console.log(JSON.stringify({ id: input.id, stage: "queued" }));
      }
    } else {
      // hook: 워커 Claude Code의 훅이 표준 입력으로 준 JSON. 출력하면 워커의 문맥에 섞이니 아무것도 찍지 않는다.
      const fields = action === "hook" ? hookFields(JSON.parse(await readStdin())) : {};
      if (values.plan !== undefined) fields.plan = (await readInput(values.plan)).trim();
      if (values.pr !== undefined) fields.pr = values.pr;
      if (values.note !== undefined) fields.note = values.note;
      if (!values.stage && !Object.keys(fields).length) throw new Error(usage);
      const goal = parseBoard(await readOptional(path)).goals.find((g) => g.id === id);
      if (!goal) throw new Error(`${id}: 없는 목표입니다`);
      // 끝났거나 개입한 목표의 워커를 사람이 이어서 써도 훅은 조용히 넘어간다.
      if (action === "report" || ACTIVE.includes(goal.stage)) {
        if (!goal.space || callerSpace() !== goal.space) {
          throw new Error(`${id}: 이 목표의 워커 스페이스(${goal.space ?? "착수 전"})에서만 보고할 수 있습니다`);
        }
        const board = await update(path, (board) => move(board, id, values.stage ?? null, "worker", fields, now));
        if (action === "report") console.log(JSON.stringify({ id, stage: board.goals.find((g) => g.id === id).stage }));
      }
    }
  }
} catch (error) {
  console.error(`fsd: ${error.code?.startsWith("ERR_PARSE_ARGS") ? usage : error.message}`);
  process.exitCode = 1;
}
