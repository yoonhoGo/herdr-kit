// 노드 그래프의 자리 계산. 화면(main.js)과 검사(check.mjs)가 같이 쓴다. gpui나 herdr API를 쓰지 않는다.
// 가운데에 오케스트레이터 고리, 좌우 두 줄에 목표 노드. 위는 범례 줄, 아래는 떠 있는 채팅바 자리로 비운다.

export const HUB_R = 92;
export const TOP = 56;
export const BOTTOM = 96;
export const CARD_H = 104;
const ROW_GAP = 28;
const HUB_GAP = 72;

// 칸은 위에서부터 왼쪽·오른쪽을 번갈아 채운다. 칸보다 많은 목표는 overflow로 센다.
export function layoutGraph({ width, height }, count) {
  const usable = Math.max(0, height - TOP - BOTTOM);
  const hub = { x: width / 2, y: TOP + usable * 0.46 };
  const w = Math.round(Math.max(200, Math.min(300, (width - 2 * HUB_R - 2 * HUB_GAP - 48) / 2)));
  const margin = Math.round(Math.max(16, Math.min(110, (width - 2 * w - 2 * HUB_R - 2 * HUB_GAP) / 2)));
  const rows = Math.max(1, Math.min(3, Math.floor(usable / (CARD_H + ROW_GAP))));
  const slots = [];
  for (let row = 0; row < rows; row++) {
    const y = Math.round(TOP + (usable * (row + 0.5)) / rows - CARD_H / 2);
    slots.push({ x: margin, y, side: "left" }, { x: width - margin - w, y, side: "right" });
  }
  const cards = slots.slice(0, count).map((slot) => ({ ...slot, w, h: CARD_H }));
  return { hub, cards, overflow: Math.max(0, count - slots.length) };
}

// 노드 안쪽 가장자리에서 고리까지의 곡선: 노드에서 수평으로 나와 고리 쪽으로 휜다.
export function link(hub, card) {
  const from = { x: card.side === "left" ? card.x + card.w : card.x, y: card.y + card.h / 2 };
  const dx = from.x - hub.x;
  const dy = from.y - hub.y;
  const length = Math.hypot(dx, dy) || 1;
  const to = { x: hub.x + (dx / length) * HUB_R, y: hub.y + (dy / length) * HUB_R };
  return { from, to, control: { x: to.x, y: from.y } };
}
