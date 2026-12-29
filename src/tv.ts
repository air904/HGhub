import "./tv.css";

/* Android TV / 車機遙控器導航（乾淨版，不含任何內容源）。
   第一次按方向鍵時啟用 tv-mode：放大字體、明顯焦點框，
   並以幾何位置在可聚焦元素間移動焦點。觸控行為不受影響；
   已被其他元件 preventDefault 的按鍵（例如播放器快轉）不攔截。 */

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[role="button"],[role="tab"],[role="menuitem"],[role="option"]';

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
}

function candidates(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => visible(el) && !el.closest("[inert],[hidden]"),
  );
}

function center(r: DOMRect) {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function move(dir: "left" | "right" | "up" | "down") {
  const list = candidates();
  if (!list.length) return;
  const current = document.activeElement as HTMLElement | null;
  if (!current || !list.includes(current)) {
    list[0].focus({ preventScroll: true });
    list[0].scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  const cr = current.getBoundingClientRect();
  const c = center(cr);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const p = center(r);
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    let primary: number;
    let secondary: number;
    if (dir === "left" || dir === "right") {
      if (dir === "left" ? dx > -8 : dx < 8) continue;
      primary = Math.abs(dx);
      secondary = Math.abs(dy);
    } else {
      if (dir === "up" ? dy > -8 : dy < 8) continue;
      primary = Math.abs(dy);
      secondary = Math.abs(dx);
    }
    // 主軸距離 + 副軸偏移加權，偏好同列/同行的鄰居
    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) {
    best.focus({ preventScroll: true });
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

const DIRS: Record<string, "left" | "right" | "up" | "down"> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

window.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  const target = e.target as HTMLElement;
  const inField = !!target.closest?.("input,textarea,select,[contenteditable=true]");
  const dir = DIRS[e.key];
  if (dir) {
    if (inField && (dir === "left" || dir === "right")) return; // 輸入框內左右鍵移游標
    document.documentElement.classList.add("tv-mode");
    e.preventDefault();
    move(dir);
    return;
  }
  if (e.key === "Enter" && document.documentElement.classList.contains("tv-mode")) {
    const el = document.activeElement as HTMLElement | null;
    if (el && el !== document.body && !inField && el.tagName !== "BUTTON" && el.tagName !== "A") {
      e.preventDefault();
      el.click();
    }
  }
  // Back / Escape 交給 App 既有邏輯（Android back-button 事件與 Escape 處理），不攔截。
});

// 觸控或滑鼠操作時退出 TV 焦點模式的外觀放大（焦點框保留給鍵盤）
window.addEventListener(
  "pointerdown",
  () => document.documentElement.classList.remove("tv-mode"),
  { passive: true },
);
