// 화면 확인과 스크린샷용 데모 보드(props.demo). 공개 저장소라 실제 회사·저장소·티켓 이름을 쓰지 않는다.
// 데모 화면은 보드 파일을 읽거나 쓰지 않고, 채팅도 오케스트레이터에게 보내지 않는다.
export function demoBoard(now = Date.now()) {
  const ago = (minutes) => new Date(now - minutes * 60000).toISOString();
  const goal = (fields) => ({ why: "데모", acceptance: ["데모"], sources: [], risk: "low", size: "M", ...fields });
  return {
    version: 1,
    orchestrator: { note: "다음 일을 고르는 중", since: ago(1) },
    goals: [
      goal({ id: "ab-12", title: "AB-12 가입 본인인증 값 서버 검증", repo: "/w/account-api", stage: "building", since: ago(24),
        activity: "acting", tool: "Bash: npm test -- signup", note: "테스트 1개 실패" }),
      goal({ id: "ab-15", title: "AB-15 취소 알림 중복 발송", repo: "/w/notify-api", stage: "planning", since: ago(6),
        activity: "thinking", tool: "Read: src/notify/send.ts" }),
      goal({ id: "kit-7", title: "FSD 레이아웃 다시 디자인", repo: "/w/herdr-kit", stage: "pr_ready", since: ago(12),
        pr: "https://github.com/example/herdr-kit/pull/42" }),
      goal({ id: "ab-20", title: "AB-20 토큰 만료 응답 코드 통일", repo: "/w/gateway", stage: "queued", since: ago(3) }),
      goal({ id: "ab-9", title: "AB-9 로그인 실패 메시지 정리", repo: "/w/account-api", stage: "proposed", since: ago(90) }),
      goal({ id: "ab-3", title: "AB-3 주문 목록 정렬", repo: "/w/shop-api", stage: "done", since: ago(300) }),
    ],
  };
}
