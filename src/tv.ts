import "./tv.css";

/* KM1 舊 WebView（Chromium 74-83）缺的 runtime API 小 polyfill。
   原專案 legacyRuntime 已補 globalThis/randomUUID/fromEntries/allSettled/
   flat/flatMap/queueMicrotask/inert/ResizeObserver；這裡只補它沒補、
   且相依套件可能用到的三個，不引入 core-js。 */
const _g = window as unknown as Record<string, unknown>;
if (typeof _g.structuredClone !== "function") {
  _g.structuredClone = (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
}
if (!Object.prototype.hasOwnProperty.call(Object, "hasOwn")) {
  Object.defineProperty(Object, "hasOwn", {
    configurable: true, writable: true,
    value: (o: object, k: PropertyKey) => Object.prototype.hasOwnProperty.call(o, k),
  });
}
const _sp = String.prototype as unknown as Record<string, unknown>;
if (typeof _sp.replaceAll !== "function") {
  _sp.replaceAll = function (this: string, search: string, replacement: string) {
    return this.split(search).join(replacement);
  };
}
const _ap = Array.prototype as unknown as Record<string, unknown>;
if (typeof _ap.at !== "function") {
  _ap.at = function (this: unknown[], i: number) {
    const n = Math.trunc(i) || 0;
    return this[n < 0 ? this.length + n : n];
  };
}

/* 白屏診斷：8 秒後 root 仍空，顯示 UA 與錯誤，讓 Alan 截圖就能判斷
   是 WebView 太舊還是其他問題。不影響正常啟動。 */
window.setTimeout(() => {
  const root = document.getElementById("root");
  if (root && root.childElementCount === 0 && !document.getElementById("tv-boot-diag")) {
    const d = document.createElement("div");
    d.id = "tv-boot-diag";
    d.style.cssText = "position:fixed;inset:0;background:#1a1a1a;color:#fff;padding:48px;font-size:22px;line-height:1.6;z-index:9999";
    d.textContent = "HGhub TV 未能啟動（畫面空白）。請截圖回報。WebView: " + navigator.userAgent;
    document.body.appendChild(d);
  }
}, 8000);

/* Android TV 遙控器導航（乾淨版，不含任何內容源）。
   目標：所有選單只用方向鍵＋確認＋返回就能完全操作。
   原 App 絕大多數可操作元素本來就是 button/input/select，
   這裡補齊：畫面外卡片可達、彈窗困焦點、label 代理聚焦、
   非原生可點擊元素補 tabindex、進度/音量條大步調整。
   觸控行為不受影響；已被其他元件 preventDefault 的按鍵不攔截。 */

const FOCUSABLE =
  'a[href],button:not([disabled]),summary,input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[role="button"],[role="tab"],[role="menuitem"],[role="menuitemradio"],[role="option"],[role="switch"]';

/* ---- 補齊不可聚焦的可點擊元素 ---- */

function enhance(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('[role="button"],[role="tab"],[role="menuitem"],[role="option"],[role="switch"],.cursor-pointer,[onclick]').forEach((el) => {
    if (!el.hasAttribute("tabindex") && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName)) {
      el.tabIndex = 0;
      el.dataset.tvClick = "1";
    }
  });
  /* checkbox/radio/file 藏在 label 裡時，讓整個 label 可聚焦，確認鍵等同點 label */
  root.querySelectorAll<HTMLLabelElement>("label").forEach((label) => {
    const input = label.querySelector<HTMLInputElement>('input[type="checkbox"],input[type="radio"],input[type="file"]');
    if (input && !input.disabled && !label.hasAttribute("tabindex")) {
      label.tabIndex = 0;
      label.dataset.tvLabel = "1";
      input.dataset.tvProxy = "1";
    }
  });
}

/* ---- 彈窗層偵測：焦點只在最上層裡移動 ---- */

function modalLayer(): HTMLElement | null {
  const dialogs = document.querySelectorAll<HTMLElement>("dialog[open]");
  if (dialogs.length) return dialogs[dialogs.length - 1];
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4 && getComputedStyle(el).visibility !== "hidden";
  });
  if (modals.length) return modals[modals.length - 1];
  /* Sheet/Modal 元件沒有 role，用其進場動畫 class 認層 */
  const sheets = document.querySelectorAll<HTMLElement>(".a-sheet,.a-scale-in");
  if (sheets.length) return sheets[sheets.length - 1].closest<HTMLElement>(".absolute") ?? sheets[sheets.length - 1];
  return null;
}

let lastModal: HTMLElement | null = null;
let focusBeforeModal: HTMLElement | null = null;

function syncModal() {
  const modal = modalLayer();
  if (modal === lastModal) return;
  if (modal) {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !modal.contains(active)) focusBeforeModal = active;
    if (document.documentElement.classList.contains("tv-mode") && !modal.contains(document.activeElement)) {
      candidates(modal)[0]?.focus({ preventScroll: true });
    }
  } else if (focusBeforeModal?.isConnected) {
    focusBeforeModal.focus({ preventScroll: true });
    focusBeforeModal = null;
  }
  lastModal = modal;
}

/* ---- 候選元素：含畫面外（捲動區/橫向列），排除隱藏與被蓋住的層 ---- */

function blocked(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    if (n.hidden || n.hasAttribute("inert")) return true;
    if (n.classList.contains("pointer-events-none") || n.classList.contains("invisible")) return true;
  }
  return false;
}

function candidates(scope?: HTMLElement | null): HTMLElement[] {
  const root = scope ?? modalLayer() ?? document;
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.dataset.tvProxy) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) <= 0.05) return false;
    return !blocked(el);
  });
}

function center(r: DOMRect) {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function focusEl(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function move(dir: "left" | "right" | "up" | "down") {
  const list = candidates();
  if (!list.length) return;
  const current = document.activeElement as HTMLElement | null;
  if (!current || !list.includes(current)) {
    /* 首屏/失焦時：落在畫面內最上方的主要項目 */
    const inView = list.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    focusEl(inView[0] ?? list[0]);
    return;
  }
  const c = center(current.getBoundingClientRect());
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of list) {
    if (el === current) continue;
    const p = center(el.getBoundingClientRect());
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
    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) focusEl(best);
  else current.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/* ---- 進度/音量條：左右鍵大步（進度 10 秒、音量 10%） ---- */

function adjustRange(input: HTMLInputElement, dir: 1 | -1) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const step = max - min > 10 ? 10 : (max - min) / 10;
  const next = Math.min(max, Math.max(min, Number(input.value) + dir * step));
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, String(next));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/* ---- 播放層鍵位：控件隱藏或焦點不在控件上時，方向鍵直接控制播放 ----
   原 App 的播放器鍵盤（Feed.tsx）只在焦點不在 button/input 上時生效，
   TV 焦點幾乎都在控件上，快轉因此到不了。這裡補播放層：
   左右快退/快轉 10 秒、上下音量、確認播放/暫停、頻道鍵換集、
   C 字幕循環、S 倍速循環、E 選集、M 靜音。面板/彈窗/倍速選單開著時不攔。 */

let osdTimer = 0;
function osd(text: string) {
  let el = document.getElementById("tv-osd");
  if (!el) {
    el = document.createElement("div");
    el.id = "tv-osd";
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add("show");
  window.clearTimeout(osdTimer);
  osdTimer = window.setTimeout(() => el?.classList.remove("show"), 1300);
}

function playingVideo(): HTMLVideoElement | null {
  const v = document.querySelector<HTMLVideoElement>("video");
  if (!v || v.readyState < 1) return null;
  const r = v.getBoundingClientRect();
  return r.width > 200 && r.height > 100 ? v : null;
}

function panelOpen(): boolean {
  return !!document.querySelector(
    'dialog[open],[aria-modal="true"],.player-speed-menu,.desktop-dock-panel.is-open,.hg-player-sheet',
  );
}

function clickByLabel(labels: string[]): boolean {
  for (const label of labels) {
    const btn = document.querySelector<HTMLButtonElement>(
      `.desktop-controls button[aria-label="${label}"]:not([disabled])`,
    );
    if (btn) { btn.click(); return true; }
  }
  return false;
}

function setVolume(v: HTMLVideoElement, delta: number) {
  const input = document.querySelector<HTMLInputElement>('.desktop-controls input[aria-label="音量"]');
  const next = Math.min(1, Math.max(0, (input ? Number(input.value) : v.volume) + delta));
  if (input) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  } else v.volume = next;
  if (next > 0) v.muted = false;
  osd(`音量 ${Math.round(next * 100)}%`);
}

function cycleSubtitle(v: HTMLVideoElement) {
  const tracks = Array.from(v.textTracks);
  if (!tracks.length) { osd("無字幕"); return; }
  const cur = tracks.findIndex((t) => t.mode === "showing");
  const next = cur + 1 >= tracks.length ? -1 : cur + 1;
  tracks.forEach((t, i) => { t.mode = i === next ? "showing" : "disabled"; });
  osd(next < 0 ? "字幕關閉" : `字幕 ${tracks[next].label || tracks[next].language || next + 1}`);
  const sel = document.querySelector<HTMLSelectElement>('select[aria-label="字幕"]');
  if (sel) {
    sel.value = String(next);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
function cycleSpeed(v: HTMLVideoElement) {
  const i = SPEEDS.indexOf(v.playbackRate);
  const next = SPEEDS[(i + 1) % SPEEDS.length] ?? 1;
  /* 走原倍速選單點選，讓 React 狀態同步，不直接改 playbackRate */
  if (clickByLabel(["倍速"])) {
    window.setTimeout(() => {
      const items = document.querySelectorAll<HTMLButtonElement>('.player-speed-menu [role="menuitemradio"]');
      items[SPEEDS.indexOf(next)]?.click();
    }, 60);
  } else v.playbackRate = next;
  osd(`倍速 ${next}x`);
}

function fmtT(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/* 回傳 true 表示已處理 */
function playbackKey(e: KeyboardEvent): boolean {
  const v = playingVideo();
  if (!v || panelOpen()) return false;
  const active = document.activeElement as HTMLElement | null;
  const onControl = !!active?.closest(".desktop-controls,.hg-mobile-control-row");
  const controlsHidden = !!document.querySelector(".desktop-controls.is-hidden,.player-root.is-idle");
  const key = e.key;

  if (key === "ChannelUp" || key === "PageUp") { if (clickByLabel(["上一集"])) { osd("上一集"); return true; } return false; }
  if (key === "ChannelDown" || key === "PageDown") { if (clickByLabel(["下一个", "下一集"])) { osd("下一集"); return true; } return false; }
  if (key === "AudioVolumeUp") { setVolume(v, 0.1); return true; }
  if (key === "AudioVolumeDown") { setVolume(v, -0.1); return true; }
  if (key === "AudioVolumeMute") { clickByLabel(["靜音", "開啟聲音"]) || (v.muted = !v.muted); osd(v.muted ? "靜音" : "開啟聲音"); return true; }
  if (key === "MediaPlay") { void v.play(); osd("播放"); return true; }
  if (key === "MediaPause") { v.pause(); osd("暫停"); return true; }
  if (key === "MediaStop") { v.pause(); osd("暫停"); return true; }

  const k = key.toLowerCase();
  if (!onControl && k === "c") { cycleSubtitle(v); return true; }
  if (!onControl && k === "s") { cycleSpeed(v); return true; }
  if (!onControl && k === "e") { return clickByLabel(["選集"]); }
  if (!onControl && k === "m") { clickByLabel(["靜音", "開啟聲音"]) || (v.muted = !v.muted); return true; }

  /* 焦點在控件上且控件可見時，方向鍵留給控件導航；其餘情況播放層接管 */
  if (onControl && !controlsHidden) return false;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + (key === "ArrowRight" ? 10 : -10)));
    osd(`${key === "ArrowRight" ? "快轉" : "快退"} ${fmtT(v.currentTime)} / ${fmtT(v.duration || 0)}`);
    return true;
  }
  if (key === "ArrowUp" || key === "ArrowDown") { setVolume(v, key === "ArrowUp" ? 0.1 : -0.1); return true; }
  if ((key === "Enter" || key === " ") && (!active || active === document.body || active.tagName === "VIDEO")) {
    if (v.paused) { void v.play(); osd("播放"); } else { v.pause(); osd("暫停"); }
    return true;
  }
  return false;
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
  const field = target.closest?.("input,textarea,select,[contenteditable=true]") as HTMLElement | null;
  const dir = DIRS[e.key];

  if (!field && playbackKey(e)) {
    document.documentElement.classList.add("tv-mode");
    e.preventDefault();
    return;
  }

  /* 媒體鍵：播放器快退/快轉/播放暫停 */
  if (e.key === "MediaPlayPause" || e.key === "MediaRewind" || e.key === "MediaFastForward") {
    const video = document.querySelector("video");
    if (video) {
      e.preventDefault();
      if (e.key === "MediaPlayPause") void (video.paused ? video.play() : video.pause());
      else video.currentTime += e.key === "MediaFastForward" ? 10 : -10;
    }
    return;
  }

  /* 返回鍵備援：遙控器 Back 在 Android 走 Tauri back-button（App 已處理）；
     這裡處理 Backspace/BrowserBack，轉成 App 既有的 Escape 邏輯，不直接退出 */
  if ((e.key === "Backspace" || e.key === "BrowserBack") && !field) {
    e.preventDefault();
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (dialog) {
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    } else {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }
    return;
  }

  if (dir) {
    if (field?.tagName === "INPUT" && (field as HTMLInputElement).type === "range" && (dir === "left" || dir === "right")) {
      e.preventDefault();
      adjustRange(field as HTMLInputElement, dir === "right" ? 1 : -1);
      return;
    }
    /* 文字輸入框內左右鍵移游標；上下鍵離開輸入框，不困死 */
    if (field && field.tagName !== "SELECT" && (dir === "left" || dir === "right")) return;
    document.documentElement.classList.add("tv-mode");
    e.preventDefault();
    move(dir);
    return;
  }

  if (e.key === "Escape" && field) {
    /* 輸入中按返回：先離開輸入框（收軟鍵盤），不退頁 */
    e.preventDefault();
    field.blur();
    return;
  }

  if ((e.key === "Enter" || e.key === " ") && document.documentElement.classList.contains("tv-mode")) {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body || field) return;
    if (el.dataset.tvClick || el.dataset.tvLabel || (el.tagName !== "BUTTON" && el.tagName !== "A" && el.tagName !== "SUMMARY")) {
      e.preventDefault();
      el.click();
    }
  }
});

/* 動態選單/彈窗/卡片出現時補齊可聚焦並同步彈窗焦點 */
let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    enhance(document);
    syncModal();
  });
}).observe(document.documentElement, { childList: true, subtree: true });

enhance(document);

/* 觸控或滑鼠操作時退出 TV 外觀放大（焦點框保留給鍵盤） */
window.addEventListener(
  "pointerdown",
  () => document.documentElement.classList.remove("tv-mode"),
  { passive: true },
);
