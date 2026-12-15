// FSD(자율 주행): FSD 스페이스에 상주하는 오케스트레이터(Claude Code)가 Jira·Slack의 해야 할 일과 개발자 요청을
// 대기열에 넣고, 자리가 나면 목표마다 worktree와 스페이스를 만들어 Claude Code 워커를 띄운다. 사람은 계획 없이
// 들어온 목표의 계획과 머지만 승인하고, 채팅 바 하나로 요청·명령하며, 언제든 개입해 넘겨받는다.

import { PathBuilder, View, div, image, svg } from "gpui-kit";
import { Button, Input, InputState, Link, TextView, Textarea, TextareaState, h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, focused, hc, home, knownAgents, layout, layouts, nextCommand, notify, props, readTextFile, run, setShared, settings, shared, spaces, theme, writeTextFile } from "herdr";
import {
  ACTIVE, ACTIVITIES, AGENT, HOME_SPACE, MAX_DRIVING, ORCHESTRATOR, ORCHESTRATOR_TAB, RISKS, SCAN, STAGES, allowedRepo, configPath, goalsPath, move,
  nextToStart, orchestratorTask, parseBoard, parseChat, parseOrchestrator, parseRoots, planMarkdown, startStage, workerSettings, workerTask,
} from "./model.mjs";
import { BOTTOM, HUB_R, TOP, layoutGraph, link } from "./graph.mjs";
import { demoBoard } from "./demo.mjs";
import { referenceSite } from "./reference.mjs";

const PANEL = "fsd";
// 감독 모드: 상태 바(bar), 노드 그래프(graph), 그 위에 떠 있는 채팅바(chat)인 레이아웃.
// queue·view는 워커 화면을 옆에 두는 레이아웃(fsd-view 블록)이 쓴다. 감독 모드에 fsd-view가 없으면 터미널을 겹쳐 띄운다.
const COCKPIT = "fsd";
const VIEW = "fsd-view";
const ROLES = ["panel", "status", "bar", "queue", "view", "graph", "chat"];
// 대기열에서 목표를 시작하는 칸. 레이아웃마다 하나씩 늘 보이는 칸만 돌린다(감독 모드는 bar, 다른 레이아웃은 status, 탭은 tab).
const DISPATCHERS = ["bar", "status", "tab"];
const APPROVE = "계획 승인. 구현을 진행하세요.";
const ICONS = "mods/workspace-chrome/";
const LEGS = ["계획", "구현", "PR"];
const LEG = { planning: 0, plan_ready: 0, building: 1, pr_ready: 2, done: 3 };
// 그래프에서 연 상세: 목표 id, 또는 대기열·이전 제안·기록 목록(LIST). 상태 바와 그래프가 같이 본다.
const SELECTED = "fsd.selected";
const LIST = "@list";
// 노드 그래프의 색. 감독 모드 레이아웃은 다크 테마로 고정한다.
const HUE = { hub: "#f7c14a", thinking: "#a48bff", acting: "#45c4ff", needs: "#ff5d73", queued: "#8b919c", idle: "#8b919c" };
const STATE = { thinking: "생각 중", acting: "조작 중", needs: "사람 필요", queued: "대기열", idle: "멈춤" };
const NEEDS = { plan_ready: "계획 승인을 기다립니다", pr_ready: "PR 머지를 기다립니다" };
const DASH = { thinking: [7, 6], acting: [7, 6], queued: [3, 6], idle: [3, 6] };
const DRAFTS = {
  reject: ["거절 사유 (오케스트레이터가 다음 스캔에 반영합니다)", "거절"],
  revise: ["계획을 어떻게 고칠까요?", "수정 요청 보내기"],
  changes: ["PR에서 무엇을 바꿀까요?", "변경 요청 보내기"],
  disengage: ["개입 사유 (오케스트레이터가 다음 스캔에 반영합니다)", "멈추고 넘겨받기"],
};

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// 워커는 착수 때 만든 스페이스(FSD · <id>)의 에이전트다. 보고한 쪽이 남긴 주소는 믿지 않는다.
const agentOf = (goal, list) => list.find((a) => a.space_name === goal.space);
const orchestratorOf = (list) => list.find((a) => a.space_name === HOME_SPACE && a.tab_name === ORCHESTRATOR_TAB);
// 본 카드와 지금 파일의 카드가 같은가. 워커가 자주 바꾸는 메모·활동·도구 한 줄은 빼고 비교한다.
const stable = ({ note: _n, activity: _a, tool: _t, ...rest }) => JSON.stringify(rest);
const sameCard = (a, b) => stable(a) === stable(b);
const message = (error) => String(error?.message ?? error);
// 입력 칸은 감싸서 쓴다. 칸의 틀(글자 줄 바깥 여백)을 누르면 Herdr가 포커스를 준 직후 "빈 곳 누름"으로 보고 키보드를 놓는다.
// 감싼 칸에서 누름을 멈춰 거기까지 가지 않게 한다(떠 있는 채팅바가 끌려가지도 않는다). Herdr의 changes mod와 같은 방법.
const field = (id, control) => div().id(id).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(control);
// 워커 훅이 남긴 활동으로 노드 상태를 정한다. 훅 기록이 없으면 Herdr가 보는 에이전트 상태로 짐작한다.
const stateOf = (goal, agent) => (goal.activity === "acting" ? "acting"
  : goal.activity === "thinking" || (!goal.activity && agent?.status === "working") ? "thinking" : "idle");
// 그래프 위에 그리는 곡선 하나. 좌표는 그래프 블록 안의 px.
function curve(from, control, to, color, dash) {
  let path = PathBuilder.stroke(2);
  if (dash) path = path.dash_array(dash);
  path = path.move_to(from.x, from.y).curve_to(to.x, to.y, control.x, control.y);
  return window.paint_path(path.build(), color).absolute().top(0).left(0).size_full();
}

function ago(iso) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 60) return `${minutes}분`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)}시간` : `${Math.floor(minutes / 1440)}일`;
}

async function worktreeRoot() {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = String((raw ? JSON.parse(raw) : {})?.worktrees?.directory ?? "~/.herdr/worktrees");
  const path = directory.replace(/^~(?=\/|$)/, home()).replace(/\/+$/, "");
  if (!path.startsWith("/")) throw new Error("settings.json worktrees.directory는 절대 경로나 ~/로 시작해야 합니다");
  return path;
}

async function claude() {
  const agent = (await knownAgents()).find((a) => a.key === AGENT);
  if (!agent?.installed) throw new Error("Claude Code를 찾지 못했습니다");
  return agent.run;
}

const icon = (name, color) => svg(`${ICONS}${name}.svg`).size(14).flex_none().text_color(color);
const siteIcon = (name, color) => svg(`mods/fsd/icons/${name}.svg`).size(15).flex_none().text_color(color);
function wash(color, opacity) {
  let hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1];
  if (!hex) return "#00000000";
  if (hex.length === 3) hex = Array.from(hex, (c) => c + c).join("");
  const base = hex.length === 8 ? parseInt(hex.slice(6), 16) : 255;
  return `#${hex.slice(0, 6)}${Math.round(base * opacity).toString(16).padStart(2, "0")}`;
}
const label = (t, text) => div().text_size(11).font_semibold().text_color(t.muted).child(text);
const line = (text) => div().min_w(0).text_ellipsis().child(text);
const paragraph = (text) => v_flex().min_w(0).children(text.split("\n").map((row) =>
  div().min_w(0).whitespace_normal().child(row || " ")));
// ponytail: links in a plan do not open; the worker wrote them and a label can hide the host. Images become links (planMarkdown).
const planBox = (t, goal) => div().p(9).rounded(7).bg(wash(t.foreground, 0.045)).text_size(12)
  .child(TextView.markdown(`plan-${goal.id}`, planMarkdown(goal.plan)).raw_html(false).selectable(true).on_link_click(() => {}));
const actionStyle = (el, t) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected));
const button = (t, id, title, action) => actionStyle(Button.new(id).flex_none().h(26).px(8).gap(5).rounded(6), t)
  .text_size(11).font_medium().text_color(t.accent).child(title).on_click(action);
const primary = (t, id, title, action) => button(t, id, title, action).bg(wash(t.accent, 0.14));
const card = (t) => v_flex().min_w(0).gap(9).p(12).rounded(10).bg(wash(t.foreground, 0.025)).border_1().border_color(t.border);
const tile = (t, contents, color = t.accent) => h_flex().size(28).flex_none().items_center().justify_center()
  .rounded(7).bg(wash(color, 0.12)).child(contents);
const dot = (color, size = 6) => div().size(size).flex_none().rounded(size).bg(color);
const chip = (t, text, color = t.muted) => h_flex().flex_none().h(20).px(7).gap(5).items_center().rounded(10)
  .bg(wash(color, 0.1)).text_size(11).font_medium().text_color(color).child(text);

function agentIcon(t, status) {
  if (status === "working") return icon("spinner", t.working).spin(900);
  if (status === "blocked") return dot(t.blocked, 8).loop("opacity", { from: 0.35, to: 1, period: 1400 });
  if (status === "done") return icon("circle-check", t.done);
  return dot(t.muted, 8);
}

// Tesla의 경로선처럼: 지난 구간은 완료 색, 지금 구간은 강조색.
function stepper(t, stage) {
  const at = LEG[stage] ?? -1;
  const row = h_flex().items_center().gap(5);
  LEGS.forEach((name, i) => {
    const color = i < at ? t.done : i === at ? t.accent : t.muted;
    if (i) row.child(div().h(2).w(16).rounded(1).bg(i <= at ? color : wash(t.foreground, 0.12)));
    row.child(h_flex().gap(4).items_center().child(dot(color, 7)).child(label(t, name).text_color(color)));
  });
  return row;
}

function referenceLink(t, item, key) {
  const site = referenceSite(item.url);
  const color = site.icon === "github" ? t.foreground : t.accent;
  return actionStyle(Link.new(key).href(item.url).min_w(0), t).tooltip(item.url).accessibility_label(item.title)
    .h_flex().items_center().gap(9).px(6).py(5).rounded(7)
    .child(tile(t, siteIcon(site.icon, color), color))
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(line(item.title).font_medium().text_color(t.foreground))
      .child(line(item.kind ? `${site.host} · ${item.kind}` : site.host).text_size(11).text_color(t.muted)))
    .child(siteIcon("external", t.muted));
}

export default class Fsd extends View {
  init(_props, cx) {
    this.role = ROLES.includes(props()?.role) ? props().role : props()?.overlay ? "launch" : "tab";
    this.demo = Boolean(props()?.demo);
    this.face = ORCHESTRATOR;
    this.size = null;
    this.raw = undefined;
    this.board = null;
    this.error = null;
    this.loading = false;
    this.busy = null;
    this.draft = null;
    this.request = InputState.new({ placeholder: "할 일을 말하거나 / 로 명령하세요: /scan /look /stop /pause /approve /merged" });
    this.request.on("change", (_e, cx) => cx.notify());
    this.request.on("submit", (_e, cx) => this.chat(cx));
    if (checking()) return;
    if (this.role === "launch") return this.launch();
    if (this.demo) {
      this.board = demoBoard();
      cx.spawn(async (cx) => { this.face = await this.readFace(); cx.notify(); });
      return;
    }
    if (this.role === "status") cx.spawn(async () => {
      for (;;) if (await nextCommand() === "toggle") this.toggle();
    });
    this.reload(cx);
    cx.timer.every(2000, (cx) => this.reload(cx));
    cx.timer.every(30000, (cx) => cx.notify());
  }

  async close() { this.clearDraft(); }

  toggle() {
    const block = findNode(layout(), PANEL);
    if (block) run(block.hidden ? "layout.show" : "layout.hide", { id: PANEL });
  }

  // 팔레트의 "FSD: 감독 모드"는 이 mod를 잠깐 띄운다. 돌아갈 레이아웃을 적어 두고 감독 레이아웃으로 바꾼다.
  launch() {
    const from = shared("layout");
    if (from !== COCKPIT) setShared("fsd.back", from);
    closeOverlay(props().overlay);
    run("layout.switch", { name: COCKPIT });
  }

  back() {
    const name = shared("fsd.back");
    run("layout.switch", name !== COCKPIT && layouts().includes(name) ? { name } : {});
  }

  // 감독 모드면 오른쪽 워커 화면(agent 블록)에 띄우고, 다른 레이아웃이면 지금 탭 위에 겹쳐 본다.
  look(agent) {
    if (!findNode(layout(), VIEW)) return run("terminal.peek", { terminal: agent.address });
    run("layout.show", { id: VIEW });
    run("agent.focus", { terminal: agent.address });
  }

  // 주행 중인 목표가 없으면 워커 화면을 접는다. 다른 일을 하던 에이전트가 그 자리에 보이지 않게.
  // 워커가 아무도 안 보일 때, 화면이 열리거나 워커가 새로 뜨거나 사라질 때만 가장 급한 워커를 골라 준다.
  // 사람이 워커 하나를 보고 있으면 바꾸지 않는다.
  syncView() {
    const node = findNode(layout(), VIEW);
    if (!node || !this.board) return;
    const active = this.board.goals.filter((goal) => ACTIVE.includes(goal.stage))
      .sort((a, b) => b.stage.endsWith("_ready") - a.stage.endsWith("_ready"));
    const list = agents();
    const workers = active.map((goal) => agentOf(goal, list)).filter(Boolean);
    const key = workers.map((agent) => agent.address).join(" ");
    const shown = focused()?.agent;
    // /look으로 띄운 오케스트레이터도 사람이 보고 있는 것으로 친다.
    const watching = Boolean(shown) && [...workers, orchestratorOf(list)].some((agent) => agent?.address === shown);
    if (!active.length && !watching) return node.hidden || run("layout.hide", { id: VIEW });
    if (workers.length && !watching && (node.hidden || key !== this.workers)) this.look(workers[0]);
    else if (node.hidden) run("layout.show", { id: VIEW });
    this.workers = key;
  }

  reload(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const raw = await readTextFile(goalsPath(appHome()));
        if (raw !== this.raw || this.error) {
          this.raw = raw;
          this.board = parseBoard(raw);
          this.error = null;
          cx.notify();
        }
        const face = await this.readFace();
        if (JSON.stringify(face) !== JSON.stringify(this.face)) {
          this.face = face;
          cx.notify();
        }
        if (this.role === "queue") this.syncView();
        this.dispatch();
      } catch (error) {
        this.error = message(error);
        cx.notify();
      } finally {
        this.loading = false;
      }
    });
  }

  // 그래프 가운데의 이름과 그림. 설정이 잘못됐으면 기본값을 쓰고 화면에 알린다.
  async readFace() {
    try {
      const face = parseOrchestrator(await readTextFile(configPath(appHome())));
      this.faceError = null;
      return face;
    } catch (error) {
      this.faceError = message(error);
      return ORCHESTRATOR;
    }
  }

  // 보드를 읽은 그대로일 때만 쓴다(CAS). 그사이 바뀌었으면 실패하고, 새 내용을 보고 다시 한다.
  async write(change) {
    const path = goalsPath(appHome());
    const raw = await readTextFile(path);
    const board = change(parseBoard(raw));
    await writeTextFile(path, `${JSON.stringify(board, null, 2)}\n`, raw);
    return board;
  }

  // 화면에 보인 카드(seen) 그대로일 때만 옮긴다. 본 내용과 워커가 받는 내용이 어긋나지 않게.
  async change(seen, to, fields, by = "human") {
    const board = await this.write((current) => {
      const now = current.goals.find((goal) => goal.id === seen.id);
      if (now && !sameCard(now, seen)) throw new Error("카드가 방금 바뀌었습니다. 바뀐 내용을 확인하고 다시 하세요.");
      return move(current, seen.id, to, by, fields, new Date().toISOString());
    });
    return board.goals.find((goal) => goal.id === seen.id);
  }

  act(cx, goal, work) {
    if (this.busy) return notify({ title: "FSD", body: "앞의 작업이 끝나면 다시 하세요.", level: "warning" });
    this.busy = goal.id;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
        if (this.draft?.id === goal.id) this.clearDraft();
      } catch (error) {
        notify({ title: `FSD · ${goal.title}`, body: message(error), level: "warning" });
      } finally {
        this.busy = null;
        this.reload(cx);
        cx.notify();
      }
    });
  }

  // 자리가 나면 대기열의 다음 목표를 시작한다. 여러 칸이 같이 돌아도 단계를 CAS로 먼저 저장하므로 한 번만 시작되고,
  // 진 칸은 조용히 넘어간다.
  dispatch() {
    if (this.starting || !DISPATCHERS.includes(this.role)) return;
    const goal = this.board && nextToStart(this.board);
    if (!goal) return;
    this.starting = true;
    this.start(goal).finally(() => { this.starting = false; });
  }

  async start(goal) {
    const branch = `fsd/${goal.id}`;
    let argv;
    let worktree;
    try {
      const roots = parseRoots(await readTextFile(configPath(appHome())), home());
      if (!allowedRepo(goal.repo, roots)) throw new Error(`허용되지 않은 저장소입니다: ${goal.repo}`);
      argv = await claude();
      worktree = `${await worktreeRoot()}/${goal.repo.split("/").pop()}/fsd-${goal.id}`;
    } catch (error) {
      return this.giveUp(goal, error);
    }
    let started;
    try {
      started = await this.change(goal, startStage(goal), { branch, worktree, space: `FSD · ${goal.id}` }, "auto");
    } catch {
      return; // 다른 칸이 먼저 시작했거나 카드가 바뀌었다. 다음 읽기에서 다시 본다.
    }
    try {
      await exec("git", ["-C", goal.repo, "fetch", "--quiet", "origin"], { timeout: 60000 }).catch(() => null);
      const head = await exec("git", ["-C", goal.repo, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
      const added = await exec("git", ["-C", goal.repo, "worktree", "add", "-b", branch, worktree, head.code === 0 ? head.stdout.trim() : "HEAD"]);
      if (added.code !== 0) throw new Error(added.stderr.trim() || "git worktree add에 실패했습니다");
    } catch (error) {
      return this.giveUp(started, error);
    }
    const cli = `${appHome()}/mods/fsd/fsd.mjs`;
    run("space.new", { name: started.space, folder: worktree, argv: [...argv, "--settings", workerSettings(cli, goal.id)], task: workerTask(started, cli), focus: false });
  }

  // 시작하지 못한 목표는 대기열로 되돌리지 않고 개입으로 기록한다. 되돌리면 2초마다 같은 실패를 되풀이한다.
  async giveUp(goal, error) {
    const reason = `시작하지 못했습니다: ${message(error)}`.slice(0, 300);
    try {
      await this.change(goal, "disengaged", { reason }, "auto");
    } catch {
      return; // 다른 칸이 이미 기록했다
    }
    notify({ title: `FSD · ${goal.title}`, body: reason, level: "warning" });
  }

  // 단계를 먼저 옮기고 워커에게 말한다. 보내지 못하면 터미널에서 직접 전하도록 알린다.
  reply(cx, goal, to, text) {
    this.act(cx, goal, async () => {
      const agent = agentOf(goal, agents());
      if (!agent) throw new Error("워커 에이전트를 찾지 못했습니다. 스페이스가 닫혔는지 확인하세요.");
      await this.change(goal, to, {});
      const sent = await hc(["send", agent.address, text]);
      if (sent.code !== 0) throw new Error(`단계는 바꿨지만 메시지를 보내지 못했습니다. 터미널에서 직접 전하세요: ${sent.stderr.trim()}`);
    });
  }

  disengage(cx, goal, reason) {
    this.act(cx, goal, async () => {
      // 주행 중인 워커만 멈춘다. 이미 개입해 사람이 이어 쓰는 터미널은 건드리지 않는다.
      const agent = ACTIVE.includes(goal.stage) && agentOf(goal, agents());
      if (agent) await hc(["interrupt", agent.address]);
      await this.change(goal, "disengaged", { reason });
      if (agent) this.look(agent);
    });
  }

  finish(cx, goal) {
    this.act(cx, goal, async () => {
      await this.change(goal, "done", {});
      const space = spaces().find((s) => s.name === goal.space);
      if (space) run("space.close", { id: space.id });
    });
  }

  // 오케스트레이터에게 말한다. 없으면 FSD 스페이스에 띄우고 그 말을 첫 메시지로 준다. 앱이 켜질 때 저절로 띄우지는 않는다.
  async say(text) {
    const agent = orchestratorOf(agents());
    if (agent) {
      const sent = await hc(["send", agent.address, text]);
      if (sent.code !== 0) throw new Error(`오케스트레이터에게 보내지 못했습니다: ${sent.stderr.trim()}`);
      return;
    }
    if (Date.now() - (this.launched ?? 0) < 30000) throw new Error("오케스트레이터가 뜨는 중입니다. 잠시 뒤 다시 보내세요.");
    const [root] = parseRoots(await readTextFile(configPath(appHome())), home());
    const args = { folder: root, argv: await claude(), task: orchestratorTask(`${appHome()}/mods/fsd/GUIDE.md`, text), focus: false };
    const space = spaces().find((s) => s.name === HOME_SPACE);
    run(space ? "tab.new" : "space.new", space ? { ...args, space: space.id, name: ORCHESTRATOR_TAB } : { ...args, name: HOME_SPACE, tab: ORCHESTRATOR_TAB });
    this.launched = Date.now();
    notify({ title: "FSD 오케스트레이터를 띄웠습니다", body: `${HOME_SPACE} 스페이스의 ${ORCHESTRATOR_TAB} 탭에서 일합니다.`, level: "info" });
  }

  talk(cx, text) {
    if (this.demo) return notify({ title: "FSD 데모", body: "데모 화면은 오케스트레이터에게 보내지 않습니다.", level: "info" });
    cx.spawn(async (cx) => {
      try {
        await this.say(text);
      } catch (error) {
        notify({ title: "FSD 오케스트레이터", body: message(error), level: "warning" });
      }
      cx.notify();
    });
  }

  // /pause: 새 착수만 멈추고 달리는 워커는 그대로 둔다. 한 번 더 하면 다시 시작한다.
  pause(cx) {
    cx.spawn(async (cx) => {
      try {
        const board = await this.write((current) => ({ ...current, paused: !current.paused }));
        notify(board.paused
          ? { title: "FSD 일시정지", body: "새 목표를 시작하지 않습니다. 달리는 워커는 계속합니다.", level: "info" }
          : { title: "FSD 다시 주행", body: "대기열의 목표를 다시 시작합니다.", level: "info" });
      } catch (error) {
        notify({ title: "FSD 일시정지", body: message(error), level: "warning" });
      }
      this.reload(cx);
    });
  }

  // 채팅 바: /로 시작하면 바로 실행하고, 그 밖의 말은 오케스트레이터에게 보낸다.
  chat(cx) {
    if (this.demo) {
      this.request.set_value("");
      return this.talk(cx, "");
    }
    let input;
    try {
      input = parseChat(this.request.value());
    } catch (error) {
      return notify({ title: "FSD", body: message(error), level: "warning" });
    }
    if (!input) return;
    this.request.set_value("");
    const { command, id, reason, say } = input;
    const fail = (body) => notify({ title: "FSD", body, level: "warning" });
    if (say !== undefined || command === "scan") return this.talk(cx, say ?? SCAN);
    if (command === "pause") return this.pause(cx);
    const list = agents();
    if (command === "look" && !id) {
      const agent = orchestratorOf(list);
      return agent ? this.look(agent) : fail("오케스트레이터가 없습니다. 채팅에 할 일을 적거나 /scan하면 뜹니다.");
    }
    const goal = this.board?.goals.find((g) => g.id === id);
    if (!goal) return fail(`${id}: 없는 목표입니다`);
    if (command === "look") {
      const agent = agentOf(goal, list);
      return agent ? this.look(agent) : fail(`${id}: 워커가 없습니다(${STAGES[goal.stage]})`);
    }
    if (command === "stop") {
      return goal.stage === "proposed" ? this.act(cx, goal, () => this.change(goal, "rejected", { reason })) : this.disengage(cx, goal, reason);
    }
    if (command === "approve") {
      return goal.stage === "proposed" ? this.act(cx, goal, () => this.change(goal, "queued", {})) : this.reply(cx, goal, "building", APPROVE);
    }
    this.finish(cx, goal); // merged
  }

  begin(cx, goal, action) {
    this.clearDraft();
    const input = TextareaState.new({ placeholder: DRAFTS[action][0], rows: 3 });
    input.on("change", (_e, cx) => cx.notify());
    this.draft = { id: goal.id, action, input };
    input.focus();
    cx.notify();
  }

  clearDraft() {
    if (!this.draft) return;
    this.draft.input.blur();
    this.draft.input.release();
    this.draft = null;
  }

  submit(cx, goal) {
    const { action, input } = this.draft;
    const text = input.value().trim();
    if (action === "reject") this.act(cx, goal, () => this.change(goal, "rejected", { reason: text }));
    else if (action === "revise") this.reply(cx, goal, "planning", `계획 수정 요청: ${text}`);
    else if (action === "changes") this.reply(cx, goal, "building", `PR 변경 요청: ${text}`);
    else this.disengage(cx, goal, text);
  }

  renderDraft(t, goal) {
    const [placeholder, title] = DRAFTS[this.draft.action];
    const busy = Boolean(this.busy);
    return v_flex().gap(6)
      .child(label(t, placeholder))
      .child(field(`draft-${goal.id}`, Textarea.new(this.draft.input).w_full().px(8).py(5).border_1().border_color(t.accent).rounded(6).text_color(t.foreground)))
      .child(h_flex().justify_end().gap(6)
        .child(button(t, `cancel-${goal.id}`, "취소", (_e, cx) => { this.clearDraft(); cx.notify(); }).text_color(t.muted).disabled(busy))
        .child(primary(t, `submit-${goal.id}`, busy ? "보내는 중…" : title, (_e, cx) => this.submit(cx, goal))
          .disabled(busy || !this.draft.input.value().trim())));
  }

  // 대기열과 이전 제안의 카드. 계획이 있으면 그 계획도 보인다. 개발자 요청이나 Jira에서 온 계획은 바로 구현, 그 밖은 승인 필요.
  renderQueued(t, goal) {
    const body = card(t);
    if (goal.sources.length) goal.sources.forEach((source, i) => body.child(referenceLink(t, source, `source-${goal.id}-${i}`)));
    else body.child(h_flex().gap(6).items_center().child(icon("square-pen", t.accent)).child(label(t, "개발자 요청")));
    body.child(paragraph(goal.title).font_semibold().text_size(14))
      .child(paragraph(goal.why).text_size(12).text_color(t.muted))
      .child(h_flex().flex_wrap().gap(5)
        .child(chip(t, goal.repo.split("/").pop()).child(icon("folder", t.muted)))
        .children(goal.risk ? [chip(t, RISKS[goal.risk], goal.risk === "high" ? t.blocked : t.muted)] : [])
        .children(goal.size ? [chip(t, `크기 ${goal.size}`)] : [])
        .children(goal.plan ? [goal.planTrusted ? chip(t, "계획 있음 · 바로 구현", t.accent) : chip(t, "계획 초안 · 승인 필요", t.blocked)] : []))
      .child(label(t, "완료 조건"))
      .child(v_flex().gap(3).children(goal.acceptance.map((item) => h_flex().items_start().gap(7).text_size(12)
        .child(div().pt(6).child(dot(t.accent, 5))).child(paragraph(item).flex_1()))));
    if (goal.plan) body.child(planBox(t, goal));
    if (this.draft?.id === goal.id) return body.child(this.renderDraft(t, goal));
    const busy = Boolean(this.busy);
    const actions = h_flex().justify_end().gap(6);
    if (goal.stage === "proposed") {
      actions.child(button(t, `reject-${goal.id}`, "거절", (_e, cx) => this.begin(cx, goal, "reject")).text_color(t.muted).disabled(busy))
        .child(primary(t, `queue-${goal.id}`, "대기열에 넣기", (_e, cx) => this.act(cx, goal, () => this.change(goal, "queued", {})))
          .disabled(busy).tooltip("자리가 나면 worktree를 만들고 Claude Code 워커가 시작합니다"));
    } else {
      actions.child(button(t, `drop-${goal.id}`, "멈추기", (_e, cx) => this.begin(cx, goal, "disengage")).text_color(t.blocked).disabled(busy));
    }
    return body.child(actions);
  }

  renderDrive(t, goal, agent) {
    const waiting = agent?.status === "blocked";
    const gate = goal.stage === "plan_ready" || goal.stage === "pr_ready";
    const cockpit = Boolean(findNode(layout(), VIEW));
    const watched = cockpit && agent && agent.address === focused()?.agent;
    const body = card(t).border_color(gate || waiting ? wash(t.blocked, 0.55) : watched ? t.accent : t.border)
      .child(h_flex().items_center().gap(8)
        .child(agentIcon(t, gate ? "blocked" : agent?.status))
        .child(paragraph(goal.title).flex_1().font_semibold())
        .children(watched ? [chip(t, "보는 중", t.accent)] : [])
        .child(label(t, ago(goal.since)).flex_none()))
      .child(stepper(t, goal.stage))
      .child(div().text_size(12).text_color(gate || waiting ? t.blocked : t.muted)
        .child(waiting && !gate ? `${STAGES[goal.stage]} · 질문에 답해 주세요` : agent || gate ? STAGES[goal.stage] : `${STAGES[goal.stage]} · 워커를 찾는 중`));
    if (goal.activity) body.child(line(`${ACTIVITIES[goal.activity] ?? goal.activity}${goal.tool ? ` · ${goal.tool}` : ""}`).text_size(12).text_color(t.muted));
    if (goal.note) body.child(paragraph(goal.note).text_size(12).text_color(t.muted));
    if (goal.stage === "plan_ready") body.child(planBox(t, goal));
    if (goal.stage === "pr_ready") body.child(referenceLink(t, { title: "PR 열기", url: goal.pr, kind: "Pull request" }, `pr-${goal.id}`));
    if (this.draft?.id === goal.id) return body.child(this.renderDraft(t, goal));
    const busy = Boolean(this.busy);
    const actions = h_flex().flex_wrap().justify_end().gap(6)
      .child(button(t, `disengage-${goal.id}`, "개입", (_e, cx) => this.begin(cx, goal, "disengage")).text_color(t.blocked).disabled(busy))
      .children(watched ? [] : [button(t, `peek-${goal.id}`, cockpit ? "보기" : "터미널 보기", () => this.look(agent)).disabled(!agent)]);
    if (goal.stage === "plan_ready") {
      actions.child(button(t, `revise-${goal.id}`, "수정 요청", (_e, cx) => this.begin(cx, goal, "revise")).disabled(busy || !agent))
        .child(primary(t, `go-${goal.id}`, "계획 승인", (_e, cx) => this.reply(cx, goal, "building", APPROVE))
          .disabled(busy || !agent));
    } else if (goal.stage === "pr_ready") {
      actions.child(button(t, `changes-${goal.id}`, "변경 요청", (_e, cx) => this.begin(cx, goal, "changes")).disabled(busy || !agent))
        .child(primary(t, `done-${goal.id}`, "완료", (_e, cx) => this.finish(cx, goal)).disabled(busy)
          .tooltip("PR을 머지했으면 완료하고 스페이스를 닫습니다"));
    }
    return body.child(actions);
  }

  renderLog(t, goal) {
    const color = goal.stage === "done" ? t.done : goal.stage === "disengaged" ? t.blocked : t.muted;
    return v_flex().gap(2).px(4).py(4)
      .child(h_flex().items_center().gap(8).child(dot(color)).child(line(goal.title).flex_1().text_size(12))
        .child(label(t, `${STAGES[goal.stage]} · ${ago(goal.since)} 전`).flex_none()))
      .children(goal.reason ? [line(goal.reason).pl(14).text_size(11).text_color(t.muted)] : []);
  }

  group(t, title, iconName, color, children) {
    return v_flex().gap(8)
      .child(h_flex().items_center().gap(7).px(2).child(icon(iconName, color))
        .child(div().text_size(12).font_semibold().text_color(color).child(title))
        .child(label(t, String(children.length))))
      .children(children);
  }

  renderStrip(t, groups) {
    const block = findNode(layout(), PANEL);
    if (block && !block.hidden) return div();
    const needs = groups.needs.length;
    const row = actionStyle(Button.new("open-fsd").h_flex().size_full().min_w(0).px(10).gap(8).items_center(), t)
      .text_size(11).on_click(() => this.toggle()).accessibility_label("FSD 패널 열기")
      .child(icon("panel-right", t.accent)).child(div().font_semibold().child("FSD"))
      .child(label(t, `주행 ${groups.driving.length + needs}`));
    if (needs) row.child(h_flex().gap(5).items_center().child(agentIcon(t, "blocked")).child(label(t, `개입 ${needs}`).text_color(t.blocked)));
    if (groups.queued.length) row.child(label(t, `대기 ${groups.queued.length}`));
    if (this.board?.paused) row.child(label(t, "일시정지").text_color(t.blocked));
    return row.child(div().flex_1()).child(icon("chevron-right", t.muted));
  }

  // 감독 모드의 상태 바: 오케스트레이터와 상태별 개수. 사람 필요를 누르면 가장 오래 기다린 목표를 연다.
  // 창을 끄는 영역(window_drag) 위에 있으니 버튼은 누름을 막아 창이 끌려가지 않게 한다.
  renderBar(t, groups) {
    const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const states = groups.driving.map(([goal, agent]) => stateOf(goal, agent));
    const count = (state) => states.filter((s) => s === state).length;
    const paused = Boolean(this.board?.paused);
    const tone = paused ? t.blocked : HUE.hub;
    const stat = (id, title, n, color, action) => stop(Button.new(id).flex_none().h(28).px(10).gap(6).items_center().rounded(8)
      .bg(wash(color, n ? 0.14 : 0.05)).border_1().border_color(wash(color, n ? 0.5 : 0.15))
      .text_size(12).font_medium().text_color(n ? color : t.muted)
      .child(title).child(div().font_bold().text_size(14).child(String(n)))
      .disabled(!n || !action).on_click(() => action?.()));
    const [oldest] = groups.needs[0] ?? [];
    return h_flex().size_full().min_w(0).pl(84).pr(10).gap(8).items_center().text_color(t.foreground)
      .child(div().flex_none().mr(4).font_bold().text_size(15).child("FSD"))
      .child(h_flex().flex_none().h(28).px(11).gap(7).items_center().rounded(14).bg(wash(tone, 0.14))
        .text_size(12).font_semibold().text_color(tone)
        .child(dot(tone, 8).loop("opacity", { from: 0.45, to: 1, period: 1600 }))
        .child(`${this.face.name} ${paused ? "일시정지" : "자율 주행 중"}`))
      .child(stat("bar-needs", "사람 필요", groups.needs.length, HUE.needs, oldest && (() => this.select(oldest.id))))
      .child(stat("bar-acting", "조작 중", count("acting"), HUE.acting))
      .child(stat("bar-thinking", "생각 중", count("thinking"), HUE.thinking))
      .child(stat("bar-queued", "대기열", groups.queued.length, HUE.queued, () => this.select(LIST)))
      .child(div().flex_1())
      .child(stop(button(t, "bar-scan", "스캔", (_e, cx) => this.talk(cx, SCAN)).child(icon("search", t.accent))
        .tooltip("오케스트레이터가 Jira·Slack에서 나에게 온 해야 할 일을 찾아 바로 시작합니다")))
      .child(stop(button(t, "bar-back", "작업 화면으로", () => this.back()).child(icon("chevron-right", t.accent))));
  }

  select(id) { setShared(SELECTED, id ?? null); }

  lookOrchestrator() {
    if (this.demo) return;
    const agent = orchestratorOf(agents());
    if (agent) return this.look(agent);
    notify({ title: "FSD", body: "오케스트레이터가 아직 없습니다. 채팅에 할 일을 적거나 /scan하면 뜹니다.", level: "info" });
  }

  // 노드를 누르면: 일하는 워커는 터미널을 겹쳐 띄우고, 사람이 필요하거나 아직 워커가 없는 목표는 상세 카드를 연다.
  open(item) {
    if (item.state !== "needs" && item.agent) return this.look(item.agent);
    this.select(item.goal.id);
  }

  renderNode(t, item, box) {
    const { goal, agent, state } = item;
    const color = HUE[state];
    const glyph = state === "acting" ? icon("terminal", color)
      : state === "thinking" ? icon("spinner", color).spin(1600)
      : state === "needs" ? dot(color, 9).loop("opacity", { from: 0.35, to: 1, period: 1400 })
      : icon("clock", color);
    const detail = state === "needs" ? NEEDS[goal.stage] ?? "질문에 답해 주세요"
      : goal.tool ?? goal.note ?? (state === "queued" ? "자리가 나면 시작합니다" : agent ? STAGES[goal.stage] : "워커를 찾는 중");
    const node = Button.new(`node-${goal.id}`).absolute().left(box.x).top(box.y).w(box.w).h(box.h)
      .h_flex().items_center().gap(12).px(14).rounded(12).bg(t.background)
      .border_1().border_color(wash(color, state === "queued" || state === "idle" ? 0.4 : 0.7)).shadow_lg().cursor_pointer()
      .child(tile(t, glyph, color).size(34))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(5).text_size(11)
          .child(line(goal.repo.split("/").pop()).text_color(t.muted)).child(div().flex_none().text_color(t.muted).child("·"))
          .child(div().flex_none().font_semibold().text_color(color).child(STATE[state])))
        .child(line(goal.title).font_semibold().text_size(13))
        .child(line(detail).text_size(11).text_color(state === "queued" || state === "idle" ? t.muted : color))
        .child(line(`${STAGES[goal.stage]} · ${ago(goal.since)}`).text_size(10).text_color(t.muted)))
      .on_click(() => this.open(item));
    return state === "queued" ? node.border_dashed() : node;
  }

  renderHub(t, hub, orchestrator) {
    const face = this.face;
    const working = orchestrator?.status === "working";
    const note = this.board?.orchestrator?.note
      ?? (orchestrator ? (working ? "생각하는 중" : "말을 기다리는 중") : "대기 중 · 할 일을 말하거나 /scan 하세요");
    const tone = working || this.demo ? HUE.thinking : orchestrator?.status === "blocked" ? HUE.needs : t.muted;
    // 생각하는 동안 눌렸다 부푼다. 생각 그림이 따로 있으면 번갈아 보인다.
    const art = div().relative().w(150).h(140)
      .loop("height", { from: 128, to: 146, period: 1800 }).loop("width", { from: 158, to: 142, period: 1800 });
    const body = image(face.image).absolute().left(0).top(0).size_full();
    if ((working || this.demo) && face.thinking !== face.image) {
      art.child(body.loop("opacity", { from: 1, to: 0, period: 5000 }))
        .child(image(face.thinking).absolute().left(0).top(0).size_full().loop("opacity", { from: 0, to: 1, period: 5000 }));
    } else art.child(body);
    return [
      div().absolute().left(hub.x - 170).top(hub.y - 170).size(340).rounded_full().border_1().border_color(wash(HUE.hub, 0.1)),
      div().absolute().left(hub.x - HUB_R).top(hub.y - HUB_R).size(2 * HUB_R).rounded_full()
        .bg(wash(HUE.hub, 0.07)).border_1().border_color(wash(HUE.hub, 0.55)),
      Button.new("hub").absolute().left(hub.x - HUB_R).top(hub.y - HUB_R).size(2 * HUB_R).rounded_full()
        .v_flex().items_center().justify_end().pb(20).cursor_pointer().child(art)
        .tooltip(orchestrator ? "오케스트레이터 터미널 보기" : "채팅에 할 일을 적으면 오케스트레이터가 뜹니다")
        .on_click(() => this.lookOrchestrator()),
      h_flex().absolute().left(hub.x - 160).top(hub.y + HUB_R + 12).w(320).justify_center().items_end().gap(6)
        .child(div().font_bold().text_size(17).text_color(HUE.hub).child(face.name))
        .child(label(t, "오케스트레이터")),
      h_flex().absolute().left(hub.x - 210).top(hub.y + HUB_R + 42).w(420).justify_center()
        .child(h_flex().min_w(0).h(26).px(12).gap(7).items_center().rounded(13).bg(wash(tone, 0.16)).text_size(12)
          .text_color(tone === t.muted ? t.foreground : tone).child(dot(tone, 6)).child(line(note))),
    ];
  }

  // 그래프에서 연 상세: 목표 하나의 카드(계획 승인·수정 요청·완료·개입), 또는 대기열·이전 제안·기록 목록.
  renderDetail(t, groups, list) {
    const selected = shared(SELECTED);
    if (!selected) return null;
    const body = v_flex().gap(14).p(12);
    let title;
    if (selected === LIST) {
      title = "대기열 · 이전 제안 · 기록";
      const newest = (a, b) => Date.parse(b.since) - Date.parse(a.since);
      if (groups.queued.length) body.child(this.group(t, "대기열", "layers", t.accent, groups.queued.map((goal) => this.renderQueued(t, goal))));
      if (groups.proposed.length) body.child(this.group(t, "이전 제안", "archive", t.muted,
        [...groups.proposed].sort(newest).map((goal) => this.renderQueued(t, goal))));
      if (groups.log.length) body.child(this.group(t, "기록", "archive", t.muted,
        [...groups.log].sort(newest).slice(0, 10).map((goal) => this.renderLog(t, goal))));
      if (!groups.queued.length && !groups.proposed.length && !groups.log.length) body.child(label(t, "비어 있습니다"));
    } else {
      const goal = this.board?.goals.find((g) => g.id === selected);
      if (!goal) return null;
      title = goal.id;
      body.child(ACTIVE.includes(goal.stage) ? this.renderDrive(t, goal, agentOf(goal, list))
        : goal.stage === "queued" || goal.stage === "proposed" ? this.renderQueued(t, goal) : this.renderLog(t, goal));
    }
    return v_flex().absolute().right(16).top(12).bottom(BOTTOM - 8).w(440).rounded(12).bg(t.background)
      .border_1().border_color(t.border).shadow_lg().overflow_hidden()
      .child(h_flex().flex_none().h(40).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(line(title).flex_1().font_semibold().text_size(13))
        .child(Button.new("detail-close").size(24).h_flex().items_center().justify_center().rounded(6).cursor_pointer()
          .child(icon("x", t.muted)).accessibility_label("닫기").on_click(() => this.select(null))))
      .child(div().id("fsd-detail").flex_1().min_h(0).overflow_y_scrollbar().child(body));
  }

  // 노드 그래프: 가운데 오케스트레이터, 좌우에 사람 필요·주행 중·대기열 목표, 상태마다 다른 색의 선.
  renderGraph(t, groups, list) {
    const root = div().id("fsd-graph").relative().size_full().overflow_hidden().text_color(t.foreground).text_size(13)
      .on_size_change((raw, cx) => {
        // 크기는 확대 전 단위로 오고, 자리(left·top)와 곡선은 확대된 단위로 그려진다.
        const zoom = Number(settings()?.zoom) || 1;
        const size = { width: raw.width / zoom, height: raw.height / zoom };
        if (this.size?.width === size.width && this.size?.height === size.height) return;
        this.size = size;
        cx.notify();
      });
    if (!this.size) return root;
    const items = [
      ...groups.needs.map(([goal, agent]) => ({ goal, agent, state: "needs" })),
      ...groups.driving.map(([goal, agent]) => ({ goal, agent, state: stateOf(goal, agent) })),
      ...groups.queued.map((goal) => ({ goal, state: "queued" })),
    ];
    const { hub, cards, overflow } = layoutGraph(this.size, items.length);
    const lines = [];
    const ends = [];
    cards.forEach((box, i) => {
      const { from, control, to } = link(hub, box);
      const state = items[i].state;
      const stroke = curve(from, control, to, wash(HUE[state], state === "queued" || state === "idle" ? 0.55 : 0.9), DASH[state]);
      lines.push(state === "thinking" || state === "needs" ? stroke.loop("opacity", { from: 0.45, to: 1, period: 1600 }) : stroke);
      ends.push(dot(HUE[state], 8).absolute().left(to.x - 4).top(to.y - 4));
    });
    // 채팅바에서 오케스트레이터로 들어가는 말의 길.
    const y1 = hub.y + HUB_R + 76;
    const y2 = this.size.height - 72;
    if (y2 - y1 > 24) {
      lines.push(curve({ x: hub.x, y: y1 }, { x: hub.x, y: (y1 + y2) / 2 }, { x: hub.x, y: y2 }, wash(HUE.hub, 0.75), [6, 6]));
      ends.push(div().absolute().left(hub.x + 10).top((y1 + y2) / 2 - 8).text_size(11).font_semibold().text_color(HUE.hub).child("요청·명령"));
    }
    const legend = h_flex().absolute().left(24).top(18).gap(16).text_size(11).text_color(t.muted)
      .children(["thinking", "acting", "needs", "queued"].map((state) => h_flex().gap(6).items_center()
        .child(div().w(16).h(2).rounded(1).bg(HUE[state])).child(STATE[state])));
    const hint = div().absolute().right(24).top(18).text_size(11).text_color(t.muted).child("노드를 누르면 그 에이전트의 터미널이 겹쳐 뜹니다");
    root.children(lines).children(ends).children(this.renderHub(t, hub, orchestratorOf(list)))
      .children(cards.map((box, i) => this.renderNode(t, items[i], box)))
      .children(cards.flatMap((box, i) => (items[i].agent && items[i].state !== "needs"
        ? [Button.new(`more-${items[i].goal.id}`).absolute().left(box.x + box.w - 30).top(box.y + 8).size(22).h_flex()
          .items_center().justify_center().rounded(6).cursor_pointer().child(icon("panel-right", t.muted))
          .tooltip("상세 보기").on_click(() => this.select(items[i].goal.id))]
        : [])))
      .child(legend).child(hint);
    const rest = [overflow ? `대기 +${overflow}` : "", groups.proposed.length ? `이전 제안 ${groups.proposed.length}` : "",
      groups.log.length ? `기록 ${groups.log.length}` : ""].filter(Boolean);
    if (rest.length) {
      root.child(Button.new("graph-list").absolute().left(20).bottom(24).h(30).px(12).gap(7).h_flex().items_center().rounded(8)
        .bg(t.background).border_1().border_color(t.border).cursor_pointer().text_size(12).text_color(t.muted)
        .child(icon("archive", t.muted)).child(rest.join(" · ")).on_click(() => this.select(LIST)));
    }
    const problem = this.error ? `FSD 보드를 읽을 수 없습니다: ${this.error}` : this.faceError;
    if (problem) {
      root.child(div().absolute().left(Math.max(16, hub.x - 280)).top(TOP - 10).w(560).p(10).rounded(8)
        .bg(t.background).border_1().border_color(t.blocked).text_size(12).text_color(t.blocked).child(paragraph(problem)));
    }
    const detail = this.renderDetail(t, groups, list);
    return detail ? root.child(detail) : root;
  }

  // 그래프 위에 떠 있는 채팅바. 틀(배경·테두리·그림자)은 Herdr가 그린다.
  renderChat(t) {
    const ready = Boolean(this.request.value().trim());
    return h_flex().w(720).h(46).pl(6).pr(2).gap(10).items_center().text_color(t.foreground)
      .child(div().size(34).flex_none().rounded(9).bg(wash(HUE.hub, 0.14)).overflow_hidden().child(image(this.face.image).size_full()))
      .child(field("chat-input", Input.new(this.request).h_full().px(6).text_size(13).border_0()).flex_1().min_w(0).h(34))
      .child(Button.new("chat-send").size(34).flex_none().h_flex().items_center().justify_center().rounded(10).cursor_pointer()
        .bg(ready ? HUE.hub : wash(HUE.hub, 0.3)).text_color("#1b1d22").font_bold().text_size(16).child("↑")
        .accessibility_label("보내기").disabled(!ready).on_click((_e, cx) => this.chat(cx)));
  }

  // 워커 화면 위의 한 줄: 지금 어느 목표의 워커를 보고 있는지.
  renderView(t, rows) {
    const bar = h_flex().size_full().min_w(0).px(12).gap(10).items_center().text_size(12).border_b(1).border_color(t.border);
    const orchestrator = orchestratorOf(agents());
    if (orchestrator && orchestrator.address === focused()?.agent) {
      return bar.child(agentIcon(t, orchestrator.status)).child(div().flex_none().font_semibold().child("오케스트레이터"))
        .child(line(this.board?.orchestrator?.note ?? "").flex_1().text_color(t.muted))
        .child(label(t, "직접 입력하면 오케스트레이터에게 바로 전달됩니다").flex_none());
    }
    const row = rows.find(([, agent]) => agent && agent.address === focused()?.agent);
    if (!row) return bar.child(icon("monitor", t.muted)).child(label(t, "카드의 [보기]를 누르면 그 워커를 여기서 지켜봅니다"));
    const [goal, agent] = row;
    return bar.child(agentIcon(t, agent.status)).child(line(goal.title).flex_1().font_semibold())
      .child(stepper(t, goal.stage))
      .child(label(t, "직접 입력하면 워커에게 바로 전달됩니다").flex_none());
  }

  render(cx) {
    if (this.role === "launch") return div();
    const t = theme();
    const list = agents();
    const groups = { needs: [], driving: [], queued: [], proposed: [], log: [] };
    for (const goal of this.board?.goals ?? []) {
      const agent = agentOf(goal, list);
      if (goal.stage === "proposed" || goal.stage === "queued") groups[goal.stage].push(goal);
      else if (!ACTIVE.includes(goal.stage)) groups.log.push(goal);
      else if (goal.stage === "plan_ready" || goal.stage === "pr_ready" || agent?.status === "blocked") groups.needs.push([goal, agent]);
      else groups.driving.push([goal, agent]);
    }
    const byOldest = (a, b) => Date.parse(a[0].since) - Date.parse(b[0].since);
    groups.needs.sort(byOldest);
    groups.driving.sort(byOldest);
    if (this.role === "status") return this.renderStrip(t, groups);
    if (this.role === "bar") return this.renderBar(t, groups);
    if (this.role === "view") return this.renderView(t, [...groups.needs, ...groups.driving]);
    if (this.role === "graph") return this.renderGraph(t, groups, list);
    if (this.role === "chat") return this.renderChat(t);

    const driving = groups.needs.length + groups.driving.length;
    const header = h_flex().flex_none().px(14).h(48).gap(8).items_center().border_b(1).border_color(t.border)
      .child(tile(t, icon("git-compare", t.accent)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center().child(div().font_semibold().child("FSD"))
          .child(label(t, this.board?.paused ? "자율 주행 · 일시정지" : "자율 주행")))
        .child(line(`주행 ${driving}/${MAX_DRIVING} · 개입 필요 ${groups.needs.length} · 대기 ${groups.queued.length}`)
          .text_size(11).text_color(t.muted)))
      .child(button(t, "scan-fsd", "스캔", (_e, cx) => this.talk(cx, SCAN)).child(icon("search", t.accent))
        .tooltip("오케스트레이터가 Jira·Slack에서 나에게 온 해야 할 일을 찾아 바로 시작합니다"));
    if (this.role === "panel") header.child(button(t, "close-fsd", "접기", () => this.toggle()).child(icon("chevron-right", t.accent)));

    const body = v_flex().w_full().max_w(760).mx_auto().gap(14).p(12);
    if (this.error) body.child(card(t).border_color(t.blocked).child(div().font_semibold().child("FSD 보드를 읽을 수 없습니다"))
      .child(paragraph(this.error).text_size(12).text_color(t.muted)));
    const orchestrator = orchestratorOf(list);
    const said = this.board?.orchestrator;
    if (orchestrator || said) {
      body.child(h_flex().items_center().gap(8).px(4).text_size(12)
        .child(agentIcon(t, orchestrator?.status)).child(div().flex_none().font_semibold().child("오케스트레이터"))
        .child(line(said ? `${said.note} · ${ago(said.since)} 전` : "말을 기다리는 중").flex_1().text_color(t.muted))
        .children(orchestrator ? [button(t, "look-orchestrator", findNode(layout(), VIEW) ? "보기" : "터미널 보기", () => this.look(orchestrator))] : []));
    }
    if (groups.needs.length) body.child(this.group(t, "개입 필요", "clock", t.blocked,
      groups.needs.map(([goal, agent]) => this.renderDrive(t, goal, agent))));
    if (groups.driving.length) body.child(this.group(t, "주행 중", "spinner", t.accent,
      groups.driving.map(([goal, agent]) => this.renderDrive(t, goal, agent))));
    if (groups.queued.length) body.child(this.group(t, this.board?.paused ? "대기열 · 일시정지" : "대기열", "layers", t.accent,
      groups.queued.map((goal) => this.renderQueued(t, goal))));
    if (groups.proposed.length) body.child(this.group(t, "이전 제안", "archive", t.muted,
      groups.proposed.sort((a, b) => Date.parse(b.since) - Date.parse(a.since)).map((goal) => this.renderQueued(t, goal))));
    if (!this.error && !driving && !groups.queued.length && !groups.proposed.length) {
      body.child(card(t).p(16).child(tile(t, icon("layers", t.accent)))
        .child(div().font_semibold().child(this.board ? "대기열이 비어 있습니다" : "FSD 보드를 읽는 중…"))
        .child(paragraph("아래에 할 일을 적으면 오케스트레이터가 목표로 만들어 바로 시작합니다. /scan은 Jira·Slack에서 나에게 온 해야 할 일을 찾습니다.")
          .text_size(12).text_color(t.muted)));
    }
    if (groups.log.length) body.child(this.group(t, "기록", "archive", t.muted,
      groups.log.sort((a, b) => Date.parse(b.since) - Date.parse(a.since)).slice(0, 5).map((goal) => this.renderLog(t, goal))));

    const composer = div().flex_none().p(10).border_t(1).border_color(t.border).child(h_flex().w_full().max_w(760).mx_auto().gap(6).items_center()
      .child(field("request-input", Input.new(this.request).h_full().px(8).rounded(6).border_1().border_color(t.border).text_size(12)).flex_1().min_w(0).h(30))
      .child(primary(t, "request-fsd", "보내기", (_e, cx) => this.chat(cx)).disabled(!this.request.value().trim())));
    return v_flex().size_full().min_w(0).text_color(t.foreground).text_size(13)
      .children(this.role === "queue" ? [] : [header])
      .child(div().id("fsd-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(body))
      .child(composer);
  }
}
