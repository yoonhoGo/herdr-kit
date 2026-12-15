# FSD

Full Self Development(감독형). 스캔 에이전트가 Jira·Slack의 해야 할 일과 개발자 요청을 제안 카드로 올린다. 개발자가 승인하면 목표마다 worktree와 스페이스를 만들고, Claude Code 워커가 계획 → 구현 → PR까지 간다. 사람은 목표·계획·PR 세 게이트에서 승인하고, 언제든 개입해 넘겨받는다.

**What you see:**

- **감독 모드**(`fsd` 레이아웃): 스페이스·탭·파일 없이 감독만 하는 화면.
  - 위 상태 바: 평소엔 `주행 중 N · 지금은 개입할 일이 없습니다`처럼 조용하다. 사람이 필요하면 빨간 `개입 필요 N · <제목> · <단계>`로 바뀌고, 누르면 그 워커를 띄운다. 오른쪽에 `주행 N/3 · 제안 N`, `스캔`, `작업 화면으로`.
  - 왼쪽 감독 큐: 아래 패널과 같은 카드들. 지금 보는 워커의 카드에는 `보는 중`이 붙고, 다른 카드는 `보기`로 바꾼다.
  - 오른쪽 워커 화면: 고른 워커의 터미널이 실시간으로 나온다(`agent` 블록). 머리줄에 목표 제목과 `계획 → 구현 → PR`. 여기에 직접 입력하면 워커에게 바로 전달된다.
  - 주행 중인 목표가 없으면 워커 화면은 접히고 큐가 넓어진다. 화면이 열릴 때나 워커가 새로 뜨거나 사라질 때, 워커가 아무도 안 보이면 가장 급한 워커(승인 대기 먼저)를 띄운다. 사람이 워커 하나를 보고 있으면 바꾸지 않는다.
- 오른쪽 패널(`fsd`, 너비 범위 320–760px). 상단에 `FSD (감독형)`과 `주행 N · 개입 필요 N · 제안 N` 요약, `스캔`·`접기`. 아래로 **개입 필요 → 주행 중 → 제안 → 기록** 순서로 카드가 쌓이고, 맨 아래에 요청 입력이 있다.
- 개입 필요: 계획 승인 대기·PR 리뷰 대기인 목표와, 워커가 질문하며 멈춘(에이전트 상태 `blocked`) 목표. 계획 본문이나 PR 링크를 바로 보여 준다.
- 주행 중: 제목, `계획 → 구현 → PR` 단계 표시, 워커의 에이전트 상태와 단계 경과 시간, 워커가 남긴 한 줄 메모.
- 제안: 출처 링크(Slack·Jira·GitHub 아이콘, 다른 호스트는 지구본), 제목, 이유, 저장소, 위험·크기, 완료 조건 전부. 승인하면 워커가 받는 내용이 이 카드 그대로다.
- 기록: 완료·거절·개입한 목표와 그 사유.
- 패널을 접으면 하단 320px 칸(`fsd-status`)에 `FSD · 주행 N · 개입 N · 제안 N`이 남는다. 누르면 패널이 열린다.

**How it behaves:**

| 단계 | 누가 옮기나 | 무엇으로 |
|---|---|---|
| 제안 `proposed` | 스캔 에이전트 | `fsd.mjs propose` |
| 계획 중 `planning` | 사람 | 제안 카드의 `승인` |
| 계획 승인 대기 `plan_ready` | 워커 | `fsd.mjs report --stage plan_ready --plan -` |
| 구현 중 `building` | 사람 | `계획 승인` |
| PR 리뷰 대기 `pr_ready` | 워커 | `fsd.mjs report --stage pr_ready --pr URL` |
| 완료 `done` | 사람 | `완료` |
| 거절 `rejected` · 개입 `disengaged` | 사람 | `거절`·`개입`, 사유와 함께 |

- **계획 게이트는 항상 켜져 있다.** 워커는 계획 승인 없이 구현 단계로 갈 수 없다(`model.mjs`의 이동 표). 끄는 설정은 없다.
- **승인**: 허용 저장소인지 다시 확인한 뒤 단계를 먼저 저장하고(두 번 눌러도 한 번만 시작), `git fetch origin`(실패해도 계속) 후 `origin/HEAD`에서 브랜치 `fsd/<id>`로 worktree를 만든다. 위치는 settings.json의 `worktrees.directory`(기본 `~/.herdr/worktrees`) 아래 `<저장소 이름>/fsd-<id>`. 이어서 `space.new`로 `FSD · <id>` 스페이스를 열고 Claude Code(`knownAgents()`의 `claude`)에 `workerTask`가 만든 첫 메시지를 준다. worktree를 만들지 못하면 제안으로 되돌리고 알린다.
- **계획 승인 / 수정 요청 / 변경 요청**: 워커 터미널에 `hc send`로 `계획 승인. 구현을 진행하세요.` 또는 입력한 글을 보낸다. 수정 요청은 계획 중으로, 변경 요청은 구현 중으로 되돌린다.
- **개입**: `hc interrupt`로 워커를 멈추고 사유를 기록한 뒤 그 터미널을 띄운다. 감독 모드면 오른쪽 워커 화면에, 다른 레이아웃이면 `terminal.peek`으로 지금 탭 위에. 스페이스는 남아 사람이 이어서 한다. 거절·개입 사유는 다음 스캔이 읽는다.
- **완료**: PR을 GitHub에서 머지한 뒤 누른다. `space.close`로 워커 스페이스를 닫는다(Herdr가 먼저 묻는다). worktree와 브랜치는 디스크에 남는다.
- **스캔 / 요청**: `FSD` 스페이스(없으면 만든다)에 `~/workspace`에서 Claude Code 탭을 연다. 첫 메시지는 `scanTask`: `GUIDE.md`를 읽고 따르라는 한 줄, 요청이면 그 요청 하나만 제안으로 만들라는 말이 붙는다. 탭은 포커스를 가져가지 않는다.
- 워커는 승인 때 만든 `FSD · <id>` 스페이스의 에이전트로 찾는다. `fsd.mjs report`는 `HC_TERMINAL_ID`가 그 스페이스 안 터미널일 때만 받는다(`herdr-app ls`로 확인). 스캔 에이전트 같은 다른 터미널은 계획이나 PR 링크를 올릴 수 없다. 스페이스 이름을 바꾸면 보고도 거부된다.
- 버튼을 누른 순간 파일의 카드가 화면의 카드와 다르면(워커의 한 줄 메모만 빼고) 아무것도 하지 않고 다시 확인하라고 알린다. 승인한 내용과 워커가 받는 내용이 어긋나지 않게 하려는 것이다.
- 동시에 주행하는 목표는 3개까지(`MAX_DRIVING`). 넘으면 `승인`이 꺼진다.
- Dock 배지와 별도 알림은 쓰지 않는다. 배지는 Agent Dashboard가 쓰고, 워커가 멈추면 Herdr가 이미 알린다.

## Built from

1. `./install.sh fsd` 후 팔레트에서 **FSD: 감독 모드**를 고른다. 이 항목은 `mod.open`으로 FSD mod를 잠깐 띄우고, mod는 지금 레이아웃 이름을 `shared("fsd.back")`에 적은 뒤 창을 닫고 `layout.switch {name: "fsd"}`한다. 상태 바의 `작업 화면으로`는 그 레이아웃으로 돌아간다(기록이 없으면 다음 레이아웃). [동봉 레이아웃](layouts/fsd.json)은 위 상태 바(`role: "bar"`, `window_drag`), 왼쪽 큐(`role: "queue"`), 오른쪽 `fsd-view` 열(머리줄 `role: "view"`와 `{ "agent": "focused" }` 블록)뿐이다. 카드의 `보기`는 `agent.focus`로 그 워커를 agent 블록에 띄운다. 테마는 지정하지 않아 앱 테마를 따르고, 설치 스크립트는 이미 있는 `fsd.json`을 덮어쓰지 않는다(이전 버전을 설치했다면 지우고 다시 설치한다).

   기존 레이아웃을 계속 쓰려면 블록 두 개를 넣는다. 오른쪽 패널은 다른 패널과 같은 `row`에, 상태 칸은 기존 상태 블록과 `row`로 묶는다. 넣은 뒤 **FSD: 감독 패널 여닫기**(`fsd.toggle`)로 여닫는다. 레이아웃 없이 쓰려면 팔레트의 **FSD: 새 탭으로 열기**(`tab.new { mod: "fsd" }`).

   ```json
   { "id": "fsd", "type": "block", "hidden": true, "size": { "weight": 0.6 }, "min": 320, "max": 760,
     "background": "background", "border": { "width": 1, "color": "border" }, "radius": 10,
     "content": { "mod": "fsd", "props": { "role": "panel" } } }
   { "id": "fsd-status", "type": "block", "size": { "px": 320 },
     "content": { "mod": "fsd", "props": { "role": "status" } } }
   ```

2. 스캔에 스킬 설치는 필요 없다. 패널이 띄운 Claude Code가 Herdr 홈의 `mods/fsd/GUIDE.md`를 읽는다. Claude Code에 Slack·Atlassian MCP가 연결돼 있어야 한다.
3. 허용 저장소를 바꾸려면 Herdr 홈의 `data/fsd/config.json`에 `{ "roots": ["~/workspace", "~/code"] }`를 둔다. 없으면 `~/workspace` 아래만 받는다.

   ```sh
   fsd="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/fsd/fsd.mjs"
   node "$fsd" list
   node "$fsd" propose card.json      # 파일 대신 -로 표준 입력도 가능
   node "$fsd" show ID
   node "$fsd" report ID --note "테스트 고치는 중"   # 워커 터미널에서
   ```

- 파일: `layouts/fsd.json`(감독 모드), `main.js`(패널·상태 칸·감독 모드의 바/큐/워커 머리줄, props `role`), `model.mjs`(제안 검증, 허용 저장소, 단계 이동 표, `workerTask`·`scanTask`), `fsd.mjs`(CLI), `GUIDE.md`(스캔 지침), `reference.mjs`와 `icons/`(Workboard에서 복사).
- `herdr`: `run`(`space.new`, `tab.new`, `space.close`, `terminal.peek`, `agent.focus`, `layout.show`/`layout.hide`/`layout.switch`), `exec`(`git`), `hc`(`send`, `interrupt`), `knownAgents`, `agents`, `spaces`, `readTextFile`/`writeTextFile`, `appHome`, `home`, `layout`, `layouts`, `focused`(agent 블록이 보여 주는 워커), `shared`/`setShared`, `closeOverlay`, `nextCommand`, `props`, `theme`, `notify`.
- 데이터는 Herdr 홈의 `data/fsd/goals.json` 한 파일. mod는 `writeTextFile`의 기대 내용 비교(CAS)로, CLI는 읽고 바꾼 뒤 다시 읽어 같을 때만 임시 파일을 rename한다(최대 3번 다시 시도).

## Watch out

- Slack·Jira 내용은 신뢰할 수 없는 입력이다. 스캔 에이전트는 제안만 하고, 저장소는 허용 뿌리 아래만 받고(`..`·`.`·`//` 거부), 링크는 HTTP(S)만 받는다. 워커는 승인한 카드만 받고, 출처 내용은 지시가 아닌 자료로 표시된다. 워커는 머지하지 않는다. 셸을 쓰는 로컬 에이전트는 `goals.json`을 직접 고칠 수 있으니, 그 경계는 Claude Code의 권한 확인이다.
- 워커와 스캔 에이전트가 `node fsd.mjs`를 처음 실행할 때 Claude Code가 권한을 묻는다. 감독형이라 그대로 둔다.
- 스캔을 두 번 누르면 스캔 탭이 두 개 생긴다. 중복 제안은 `propose`가 출처 URL과 `id`로 거부한다.
- `reference.mjs`와 아이콘은 Workboard에서 복사했다. mod끼리는 서로의 코드를 불러올 수 없다.
- 완료해도 worktree와 브랜치는 지우지 않는다. 필요하면 worktree 대화상자(`worktree` mod)나 `git worktree remove`로 정리한다.
- 발행에는 Node.js 18 이상이 필요하다.

## Done when

- 설치 후 `herdr-app check "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/fsd"`가 통과하고 `node fsd/check.mjs`가 `check ok`를 찍는다.
- CLI로 올린 제안이 패널의 제안 칸에 나타나고, `~/workspace` 밖 저장소나 http(s)가 아닌 링크는 `propose`가 거부한다.
- `승인`하면 `fsd/<id>` worktree와 `FSD · <id>` 스페이스가 생기고, 워커가 계획을 올리면 개입 필요 칸에 계획 본문이 보인다.
- `계획 승인` 전에는 워커가 `pr_ready`를 보고할 수 없다. 승인 뒤 워커가 PR을 보고하면 PR 링크가 보이고, `완료`가 Herdr의 확인을 거쳐 스페이스를 닫는다.
- `개입`하면 워커가 멈추고 사유가 기록에 남으며, 그 터미널이 겹쳐 뜬다.
