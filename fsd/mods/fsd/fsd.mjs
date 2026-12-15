import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { configPath, goalsPath, move, parseBoard, parseRoots, propose } from "./model.mjs";

const usage = "node fsd.mjs propose [JSON_FILE|-] | list | show ID | report ID [--stage plan_ready|pr_ready] [--plan FILE|-] [--pr URL] [--note TEXT]";

async function readOptional(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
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
    const valid = !extra.length && (action === "report" || !reportFlags) && (action === "propose"
      || (action === "list" && id === undefined) || ((action === "show" || action === "report") && id));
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
    } else if (action === "propose") {
      const input = JSON.parse(await readInput(id));
      const roots = parseRoots(await readOptional(configPath(home)), homedir());
      await update(path, (board) => propose(board, input, roots, now));
      console.log(JSON.stringify({ id: input.id, stage: "proposed" }));
    } else {
      const fields = {};
      if (values.plan !== undefined) fields.plan = (await readInput(values.plan)).trim();
      if (values.pr !== undefined) fields.pr = values.pr;
      if (values.note !== undefined) fields.note = values.note;
      if (process.env.HC_TERMINAL_ID) fields.terminal = process.env.HC_TERMINAL_ID;
      if (!values.stage && !Object.keys(fields).length) throw new Error(usage);
      const board = await update(path, (board) => move(board, id, values.stage ?? null, "worker", fields, now));
      console.log(JSON.stringify({ id, stage: board.goals.find((g) => g.id === id).stage }));
    }
  }
} catch (error) {
  console.error(`fsd: ${error.code?.startsWith("ERR_PARSE_ARGS") ? usage : error.message}`);
  process.exitCode = 1;
}
