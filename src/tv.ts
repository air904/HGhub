import "./tv.css";
import { invoke } from "@tauri-apps/api/core";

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

/* ---- 字體三級：F 鍵（鍵盤）或遙控器黃色鍵循環，存 localStorage ----
   遙控器多半沒有 F 鍵，黃色鍵的 web key 值各廠不一（ColorF2Yellow 為
   W3C UI Events 標準名），KM1 實機鍵碼未驗證；驗證前以 F 鍵為準，
   兩者都攔、攔不到不影響其他功能。 */
const FONT_TIERS = ["", "tv-font-large", "tv-font-xlarge"] as const;
const FONT_LABELS = ["字體 標準", "字體 大", "字體 特大"];
let fontTier = 0;
try {
  fontTier = Math.min(2, Math.max(0, Number(localStorage.getItem("hghub-tv-font")) || 0));
} catch { /* localStorage 不可用時用預設級 */ }
function applyFontTier() {
  const html = document.documentElement;
  FONT_TIERS.forEach((c) => { if (c) html.classList.remove(c); });
  const cls = FONT_TIERS[fontTier];
  if (cls) html.classList.add(cls);
}
applyFontTier();
function cycleFontTier() {
  fontTier = (fontTier + 1) % FONT_TIERS.length;
  applyFontTier();
  try { localStorage.setItem("hghub-tv-font", String(fontTier)); } catch { /* 存不了就只影響本次 */ }
  document.documentElement.classList.add("tv-mode");
  osd(FONT_LABELS[fontTier]);
}

/* ---- Feed（mode-preview）上下切換 ----
   根因：Android 被原 App 判為 mobile，桌面版 .hg-preview-pager
   （上一个/下一个）根本不渲染；原 Feed 鍵盤上下換支又只在焦點不在
   button/input 上時生效，而 TV 焦點都在按鈕上；tv.ts 播放層還把
   上下鍵攔去調音量。三者疊加，遙控器上下切不了下一支。
   修法只在 tv.ts：注入 TV 專用上下頁按鈕（掛 body，不動 React 樹），
   上下鍵在瀏覽層（pager/body/video/觀看鈕/進度條）直接切換——
   以合成 ArrowUp/Down 事件派發到 preview 根節點，走原 Feed handler
   的 go(±1)，佇列/載入下一頁/鎖定/面板守衛全由原邏輯把關，
   不碰插件呼叫與佇列狀態。焦點在控件區（搜尋/右側動作/簡介/重試）
   時上下鍵維持空間導航，右鍵回 pager 瀏覽層；頻道/Page 鍵任何
   瀏覽/控件焦點都可切。面板/彈窗/鎖定/文字欄位時不攔。 */

let feedDispatching = false;
let feedLastSwitch = 0;
let feedSwitchToken = 0;

function feedRoot(): HTMLElement | null {
  const roots = Array.from(document.querySelectorAll<HTMLElement>(".hg-player-ui.mode-preview"));
  for (let i = roots.length - 1; i >= 0; i--) {
    const r = roots[i].getBoundingClientRect();
    if (r.width < 200 || r.height < 100) continue;
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
    if (getComputedStyle(roots[i]).visibility === "hidden") continue;
    if (blocked(roots[i])) continue;
    return roots[i];
  }
  return null;
}

function feedTitle(root: HTMLElement): string {
  return root.querySelector(".hg-preview-copy h1")?.textContent?.trim() || "";
}

function feedSwitch(dir: 1 | -1): boolean {
  const root = feedRoot();
  if (!root || root.classList.contains("is-locked") || panelOpen()) return false;
  const now = Date.now();
  if (now - feedLastSwitch < 650) return true; /* 連按/長按不跳支，節流同原滾輪 700ms 量級 */
  feedLastSwitch = now;
  const before = feedTitle(root);
  const token = ++feedSwitchToken;
  osd(dir > 0 ? "下一支 ↓" : "上一支 ↑");
  feedDispatching = true;
  try {
    root.dispatchEvent(new KeyboardEvent("keydown", {
      key: dir > 0 ? "ArrowDown" : "ArrowUp", bubbles: true, cancelable: true,
    }));
  } finally {
    feedDispatching = false;
  }
  /* 切換後以標題變化確認；沒變可能是邊界、載入下一頁中或同名作品，
     DOM 無佇列位置（mobile 不渲染計數），不假裝知道是哪一種。 */
  window.setTimeout(() => {
    if (token !== feedSwitchToken) return;
    const next = feedRoot();
    const title = next ? feedTitle(next) : "";
    if (title && title !== before) {
      osd(`${dir > 0 ? "下一支" : "上一支"} · ${title.length > 24 ? title.slice(0, 24) + "…" : title}`);
    } else {
      window.setTimeout(() => {
        if (token !== feedSwitchToken) return;
        const later = feedRoot();
        if (!later || feedTitle(later) === before) {
          osd(dir > 0 ? "已是最後一支，或仍在載入" : "已是第一支，或仍在載入");
        }
      }, 700);
    }
  }, 450);
  return true;
}

function ensureFeedPager() {
  const root = feedRoot();
  let pager = document.getElementById("tv-feed-pager");
  if (!root || root.classList.contains("is-locked") || panelOpen()) {
    pager?.remove();
    return;
  }
  if (!pager) {
    pager = document.createElement("div");
    pager.id = "tv-feed-pager";
    pager.setAttribute("aria-label", "Feed 上下切換");
    const mk = (label: string, glyph: string, dir: 1 | -1) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = glyph;
      b.setAttribute("aria-label", label);
      b.dataset.tvFeedDir = String(dir);
      b.addEventListener("click", () => feedSwitch(dir));
      return b;
    };
    pager.appendChild(mk("上一支", "▲", -1));
    pager.appendChild(mk("下一支", "▼", 1));
    document.body.appendChild(pager);
  }
  /* clean 模式（標題/動作列全隱藏）時 pager 跟著淡出，聚焦才浮現 */
  pager.classList.toggle("tv-feed-clean", !root.querySelector(".hg-preview-heading"));
  /* 進 Feed 或切支後焦點遺失（舊卡片卸載）時，落在下一支鈕當瀏覽錨點 */
  const active = document.activeElement as HTMLElement | null;
  if (document.documentElement.classList.contains("tv-mode")
    && (!active || active === document.body || !active.isConnected)) {
    pager.querySelector<HTMLButtonElement>('[data-tv-feed-dir="1"]')?.focus({ preventScroll: true });
  }
}

/* 焦點在 preview 控件區（搜尋/動作/簡介/重試等按鈕）時上下鍵歸導航；
   pager、觀看完整作品鈕、進度條屬瀏覽層，上下鍵直接切換。 */
function inFeedControlZone(root: HTMLElement, active: HTMLElement | null): boolean {
  if (!active || !root.contains(active)) return false;
  if (active.closest(".hg-preview-watch") || active.closest('input[aria-label="预览进度"]')) return false;
  return !!active.closest('button,a,input,select,textarea,[role="button"]');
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
  if (panelOpen() || document.querySelector(".player-root.is-locked")) return false;
  const active = document.activeElement as HTMLElement | null;
  const key = e.key;

  /* Feed 切換不依賴 video 就緒（緩衝/報錯時也要能跳下一支）；
     進度條聚焦時上下鍵同樣切換，左右鍵仍是 seek（主 handler 處理）。 */
  const feed = feedRoot();
  if (feed && !feed.classList.contains("is-locked")) {
    const inControl = inFeedControlZone(feed, active);
    if (key === "ChannelUp" || key === "PageUp") return feedSwitch(-1);
    if (key === "ChannelDown" || key === "PageDown") return feedSwitch(1);
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (inControl) return false; /* 控件區上下鍵空間導航 */
      if (e.repeat) return true; /* 長按不連跳 */
      return feedSwitch(key === "ArrowDown" ? 1 : -1);
    }
    if (key === "ArrowRight" && inControl) {
      /* 控件區右鍵回瀏覽層 pager，之後上下鍵即切換 */
      ensureFeedPager();
      document.querySelector<HTMLButtonElement>('#tv-feed-pager [data-tv-feed-dir="1"]')
        ?.focus({ preventScroll: true });
      osd("上下鍵切換");
      return true;
    }
  }
  /* 進度條等 range 聚焦時只處理上面的 Feed 上下鍵，其餘播放鍵不攔 */
  if (active?.tagName === "INPUT" && (active as HTMLInputElement).type === "range") return false;

  const v = playingVideo();
  if (!v) return false;
  const onControl = !!active?.closest(
    ".desktop-controls,.hg-mobile-control-row,#tv-feed-pager,.hg-preview-watch,.hg-preview-actions,.hg-preview-heading,.hg-preview-synopsis",
  );
  const controlsHidden = !!document.querySelector(".desktop-controls.is-hidden,.player-root.is-idle");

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

/* ---- 螢幕鍵盤：KM1 軟鍵盤叫不出時的替代輸入 ----
   觸發：tv-mode 下文字輸入框聚焦按確認鍵（Enter），攔下表單送出改開鍵盤；
   搜尋送出走鍵盤內「搜尋」鈕或原「搜索片源」鈕。
   內容：英數/符號鍵＋搜尋歷史詞（localStorage hpp.searchHistory，原 App 已存 20 筆）；
   中文輸入仍靠系統輸入法（聚焦時主動 click 嘗試叫出）或歷史/熱門詞按鈕，
   本鍵盤不含中文詞庫、不假裝能打中文。語音輸入未驗證，不實作。
   返回/Escape 關鍵盤回原輸入框，不退頁。 */
let kbTarget: HTMLInputElement | HTMLTextAreaElement | null = null;
let kbCaps = false;

function isTextField(el: HTMLElement | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName !== "INPUT") return false;
  const t = (el as HTMLInputElement).type;
  return ["text", "search", "url", "email", "password", "number", "tel", ""].includes(t);
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function kbPreview() {
  const p = document.getElementById("tv-kb-preview");
  if (!p || !kbTarget) return;
  const v = kbTarget.value;
  const masked = kbTarget.tagName === "INPUT" && (kbTarget as HTMLInputElement).type === "password";
  p.textContent = v ? (masked ? "•".repeat(v.length) : v) : "（空白）";
}

function closeTvKeyboard(refocus = true) {
  document.getElementById("tv-keyboard")?.remove();
  const t = kbTarget;
  kbTarget = null;
  if (refocus && t?.isConnected) t.focus({ preventScroll: true });
}

function kbInsert(text: string) {
  if (!kbTarget) return;
  setFieldValue(kbTarget, kbTarget.value + text);
  kbPreview();
}

function openTvKeyboard(target: HTMLInputElement | HTMLTextAreaElement) {
  closeTvKeyboard(false);
  kbTarget = target;
  kbCaps = false;
  const wrap = document.createElement("div");
  wrap.id = "tv-keyboard";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", "螢幕鍵盤");
  const preview = document.createElement("div");
  preview.id = "tv-kb-preview";
  wrap.appendChild(preview);
  const hint = document.createElement("div");
  hint.className = "tv-kb-hint";
  hint.textContent = "方向鍵選字、確認鍵輸入；中文請用系統輸入法或下方歷史詞；返回鍵關閉";
  wrap.appendChild(hint);

  const isPassword = target.tagName === "INPUT" && (target as HTMLInputElement).type === "password";
  if (!isPassword) {
    try {
      const hist = JSON.parse(localStorage.getItem("hpp.searchHistory") || "[]") as unknown;
      if (Array.isArray(hist) && hist.length) {
        const row = document.createElement("div");
        row.className = "tv-kb-row tv-kb-history";
        hist.filter((h): h is string => typeof h === "string" && !!h).slice(0, 8).forEach((h) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = h;
          b.addEventListener("click", () => { if (kbTarget) { setFieldValue(kbTarget, h); kbPreview(); } });
          row.appendChild(b);
        });
        wrap.appendChild(row);
      }
    } catch { /* 歷史讀不到就只顯示鍵盤 */ }
  }

  const keyRows = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm-_./:"];
  const letterBtns: HTMLButtonElement[] = [];
  keyRows.forEach((rowText) => {
    const row = document.createElement("div");
    row.className = "tv-kb-row";
    rowText.split("").forEach((ch) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tv-kb-key";
      b.textContent = ch;
      b.dataset.ch = ch;
      if (/[a-z]/.test(ch)) letterBtns.push(b);
      b.addEventListener("click", () => kbInsert(kbCaps ? ch.toUpperCase() : ch));
      row.appendChild(b);
    });
    wrap.appendChild(row);
  });

  const actions = document.createElement("div");
  actions.className = "tv-kb-row tv-kb-actions";
  const addAction = (label: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", fn);
    actions.appendChild(b);
    return b;
  };
  addAction("空格", () => kbInsert(" "));
  addAction("退格", () => { if (kbTarget) { setFieldValue(kbTarget, kbTarget.value.slice(0, -1)); kbPreview(); } });
  addAction("清空", () => { if (kbTarget) { setFieldValue(kbTarget, ""); kbPreview(); } });
  addAction("大小寫", () => {
    kbCaps = !kbCaps;
    letterBtns.forEach((b) => { b.textContent = kbCaps ? (b.dataset.ch || "").toUpperCase() : b.dataset.ch || ""; });
  });
  if (target.tagName === "TEXTAREA") addAction("換行", () => kbInsert("\n"));
  const form = target.closest("form");
  if (form) addAction("搜尋", () => {
    const t = kbTarget;
    closeTvKeyboard(false);
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]:not([disabled])');
    if (submit) submit.click();
    else if (typeof form.requestSubmit === "function") form.requestSubmit();
    t?.blur();
  });
  addAction("完成", () => closeTvKeyboard(true));
  addAction("取消", () => closeTvKeyboard(true));
  wrap.appendChild(actions);
  document.body.appendChild(wrap);
  kbPreview();
  wrap.querySelector<HTMLButtonElement>(".tv-kb-key")?.focus({ preventScroll: true });
}

/* 聚焦文字框時主動 click，嘗試叫出系統軟鍵盤（KM1 未驗證，叫不出就用螢幕鍵盤） */
window.addEventListener("focusin", (e) => {
  const el = e.target as HTMLElement;
  if (document.documentElement.classList.contains("tv-mode") && isTextField(el) && !document.getElementById("tv-keyboard")) {
    window.setTimeout(() => { if (document.activeElement === el) el.click(); }, 50);
  }
});

const DIRS: Record<string, "left" | "right" | "up" | "down"> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

window.addEventListener("keydown", (e) => {
  if (feedDispatching) return; /* Feed 合成事件只給原 Feed handler，不重入 tv 層 */
  if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
  const target = e.target as HTMLElement;
  const field = target.closest?.("input,textarea,select,[contenteditable=true]") as HTMLElement | null;
  if (document.getElementById("tv-keyboard") && (e.key === "Escape" || e.key === "BrowserBack")) {
    e.preventDefault();
    closeTvKeyboard(true);
    return;
  }
  if (e.key === "Enter" && isTextField(field) && document.documentElement.classList.contains("tv-mode")) {
    e.preventDefault();
    openTvKeyboard(field);
    return;
  }
  const dir = DIRS[e.key];

  if (!field && (e.key === "f" || e.key === "F" || e.key === "ColorF2Yellow")) {
    e.preventDefault();
    cycleFontTier();
    return;
  }

  const isRange = field?.tagName === "INPUT" && (field as HTMLInputElement).type === "range";
  if ((!field || isRange) && playbackKey(e)) {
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
    ensureFeedPager();
    enhancePages();
  });
}).observe(document.documentElement, { childList: true, subtree: true });

enhance(document);
ensureFeedPager();
enhancePages();

/* ================================================================
   Alan 2027-01-01 五項改版（DOM 增強，不改 App 本體、不預置內容源）
   1. 首頁亂數推播 2. 搜索群組 3. 分類排序按鈕
   4. 分類長名稱跑馬燈 5. 我的群組開關
   排序一律用 CSS order，不搬 React 子節點，避免卸載時出錯。
   ================================================================ */

interface TvPlugin { id: string; name: string; enabled: boolean; kind: string }
interface TvGroup { id: string; name: string; pluginIds: string[] }
const TV_GROUPS_KEY = "hghub-tv.sourceGroups.v1";

function tvPlugins(): TvPlugin[] {
  try {
    const raw = JSON.parse(localStorage.getItem("hpp.plugins") || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => p && p.meta && p.meta.id).map((p) => ({
      id: String(p.meta.id), name: String(p.meta.name || p.meta.id),
      enabled: p.enabled !== false, kind: String(p.meta.kind || "source"),
    }));
  } catch { return []; }
}
function tvGroups(): TvGroup[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TV_GROUPS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    /* 群組互斥（Alan 定版）：同一數據源只能屬一個群組，舊資料重複時保留第一組 */
    const seen = new Set<string>();
    return raw.filter((g) => g && g.id && g.name && Array.isArray(g.pluginIds))
      .map((g) => ({
        id: String(g.id), name: String(g.name),
        pluginIds: (g.pluginIds as string[]).filter((id) => {
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        }),
      }));
  } catch { return []; }
}
function tvSaveGroups(groups: TvGroup[]) {
  try { localStorage.setItem(TV_GROUPS_KEY, JSON.stringify(groups)); } catch { /* 存不了就只影響本次 */ }
}
function tvShuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function tvCards(container: HTMLElement): HTMLElement[] {
  return Array.from(container.children).filter((el): el is HTMLElement =>
    el instanceof HTMLElement && (el.classList.contains("hpp-media-card") || el.classList.contains("legacy-row-card")));
}
/* 上架時間判斷：盡量解析卡片文字裡的完整日期，退而求其次年月、年份；解析不到回 0（排序時放最後） */
function tvCardDate(card: HTMLElement): number {
  const text = card.textContent || "";
  let m = text.match(/(20\d{2}|19\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = text.match(/(20\d{2}|19\d{2})[-/.年](\d{1,2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, 1);
  m = text.match(/(19|20)\d{2}/);
  return m ? Date.UTC(parseInt(m[0], 10), 0, 1) : 0;
}
type TvSortMode = "new" | "old" | "random" | "restore";
const TV_SORT_KEY = "hghub-tv.categorySort.v1";
function tvSortPrefs(): Record<string, TvSortMode> {
  try {
    const raw = JSON.parse(localStorage.getItem(TV_SORT_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}
function tvSaveSortPref(key: string, mode: TvSortMode) {
  try {
    const prefs = tvSortPrefs();
    if (mode === "restore") delete prefs[key];
    else prefs[key] = mode;
    localStorage.setItem(TV_SORT_KEY, JSON.stringify(prefs));
  } catch { /* 存不了就只影響本次 */ }
}
function tvSortKey(container: HTMLElement): string {
  const block = container.closest(".hpp-category-preview");
  const heading = block?.querySelector(".legacy-category-heading")?.textContent?.trim();
  if (heading) return "block:" + heading;
  const page = container.closest(".hpp-category-page");
  const grids = page ? Array.from(page.querySelectorAll(".hpp-cards")) : [];
  const title = page?.querySelector("h1,h2")?.textContent?.trim() || "category";
  return `grid:${title}:${grids.indexOf(container)}`;
}
function tvSortCards(container: HTMLElement, mode: TvSortMode) {
  const cards = tvCards(container);
  container.dataset.tvSortApplied = mode + ":" + cards.length;
  if (mode === "restore") { cards.forEach((c) => { c.style.order = ""; }); return; }
  const indexed = cards.map((c, i) => ({ c, i, d: tvCardDate(c) }));
  if (mode === "random") {
    tvShuffle(indexed).forEach((x, pos) => { x.c.style.order = String(pos); });
  } else {
    indexed.sort((a, b) => {
      if (!a.d && !b.d) return a.i - b.i;
      if (!a.d) return 1;
      if (!b.d) return -1;
      return (mode === "new" ? b.d - a.d : a.d - b.d) || a.i - b.i;
    }).forEach((x, pos) => { x.c.style.order = String(pos); });
  }
}
function tvBtn(label: string, fn: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tv-enhance-btn";
  b.textContent = label;
  b.addEventListener("click", fn);
  return b;
}

/* ---- 1. 首頁亂數推播 ---- */
function tvHomeShuffle() {
  document.querySelectorAll<HTMLElement>(".hpp-home-source .hpp-section").forEach((section) => {
    const cardsBox = section.querySelector<HTMLElement>(".hpp-cards");
    if (!cardsBox) return;
    const count = tvCards(cardsBox).length;
    if (count > 1 && section.dataset.tvShuffledFor !== String(count)) {
      section.dataset.tvShuffledFor = String(count);
      tvSortCards(cardsBox, "random");
    }
    const title = section.querySelector<HTMLElement>(".hpp-section-title");
    if (title && !title.querySelector(".tv-shuffle-btn")) {
      const b = tvBtn("🎲 亂數推播", () => { tvSortCards(cardsBox, "random"); osd("已亂數重排"); });
      b.classList.add("tv-shuffle-btn");
      title.appendChild(b);
    }
  });
  /* 沉浸式首頁佇列本體已逐批 shuffle，DOM 摸不到佇列；
     在 Feed pager 加亂數跳支，走原上下切換邏輯隨機前進 3–10 支。 */
  const pager = document.getElementById("tv-feed-pager");
  if (pager && !pager.querySelector(".tv-feed-random")) {
    const b = tvBtn("🎲", () => tvFeedRandomJump());
    b.classList.add("tv-feed-random");
    b.setAttribute("aria-label", "亂數跳一支");
    pager.appendChild(b);
  }
}
let tvJumping = false;
function tvFeedRandomJump() {
  if (tvJumping) return;
  const root = feedRoot();
  if (!root) return;
  tvJumping = true;
  const steps = 3 + Math.floor(Math.random() * 8);
  let done = 0;
  osd("亂數推播中…");
  const timer = window.setInterval(() => {
    const r = feedRoot();
    if (!r || done >= steps) {
      window.clearInterval(timer);
      tvJumping = false;
      if (r) osd("🎲 " + (feedTitle(r) || "亂數推播"));
      return;
    }
    done++;
    r.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  }, 720);
}

/* ---- 3+4. 分類排序按鈕與長名稱跑馬燈 ---- */
function tvSortBar(container: HTMLElement): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "tv-sort-bar";
  bar.setAttribute("aria-label", "排序");
  const key = tvSortKey(container);
  const defs: Array<[TvSortMode, string, string]> = [
    ["new", "最新", "依上架時間：最新在前（已記住）"],
    ["old", "最舊", "依上架時間：最舊在前（已記住）"],
    ["random", "🎲 亂數", "已亂數排序（已記住）"],
    ["restore", "還原", "已還原原始排序"],
  ];
  const paint = () => {
    const cur = tvSortPrefs()[key];
    bar.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      const on = b.dataset.tvSortMode === cur;
      b.classList.toggle("tv-sort-on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  };
  defs.forEach(([mode, label, msg]) => {
    const b = tvBtn(label, () => {
      tvSortCards(container, mode);
      tvSaveSortPref(key, mode);
      paint();
      osd(msg);
    });
    b.dataset.tvSortMode = mode;
    bar.appendChild(b);
  });
  paint();
  return bar;
}
/* 進頁自動套用記住的排序；卡片數變了（非同步載入）就重套一次 */
function tvApplySavedSort(container: HTMLElement) {
  const mode = tvSortPrefs()[tvSortKey(container)];
  if (!mode) return;
  if (container.dataset.tvSortApplied === mode + ":" + tvCards(container).length) return;
  tvSortCards(container, mode);
}
function tvCategoryEnhance() {
  const page = document.querySelector<HTMLElement>(".hpp-category-page");
  if (!page) return;
  page.querySelectorAll<HTMLElement>(".hpp-category-preview").forEach((block) => {
    const strip = block.querySelector<HTMLElement>(".hpp-preview-strip");
    if (!strip) return;
    if (!block.querySelector(":scope > .tv-sort-bar")) {
      const heading = block.querySelector<HTMLElement>(".legacy-category-heading");
      if (heading && heading.parentElement === block) heading.after(tvSortBar(strip));
      else block.prepend(tvSortBar(strip));
    }
    tvApplySavedSort(strip);
  });
  page.querySelectorAll<HTMLElement>(".hpp-cards").forEach((grid) => {
    if (tvCards(grid).length < 2) return;
    if (!grid.previousElementSibling?.classList.contains("tv-sort-bar")) {
      grid.before(tvSortBar(grid));
    }
    tvApplySavedSort(grid);
  });
  /* 跑馬燈全跑（Alan 定版）：所有分類卡片名稱都跑，overflow hidden 限制在方格內；
     溢出跑完整距離，沒溢出小幅來回 */
  page.querySelectorAll<HTMLElement>(".hpp-media-card strong, .legacy-row-card .clamp-1").forEach((el) => {
    if (el.dataset.tvMarquee) return;
    const text = el.textContent || "";
    if (!text.trim()) return;
    el.dataset.tvMarquee = "1";
    el.classList.add("tv-marquee");
    const inner = document.createElement("span");
    inner.className = "tv-marquee-inner";
    inner.textContent = text;
    el.textContent = "";
    el.appendChild(inner);
    const dist = inner.scrollWidth - el.clientWidth;
    if (dist > 4) {
      inner.style.setProperty("--tv-marquee-dist", `-${dist + 12}px`);
      inner.style.animationDuration = `${Math.max(4, dist / 28)}s`;
    } else {
      inner.style.setProperty("--tv-marquee-dist", "8px");
      inner.style.animationDuration = "6s";
    }
  });
}

/* ---- 2+5. 插件數據源群組 ---- */
function tvGroupPanel(kind: "search" | "profile"): HTMLElement {
  const panel = document.createElement("section");
  panel.className = "tv-group-panel";
  panel.dataset.tvGroupPanel = kind;
  renderGroupPanel(panel, kind);
  return panel;
}
function renderGroupPanel(panel: HTMLElement, kind: "search" | "profile") {
  const plugins = tvPlugins().filter((p) => p.kind !== "resolver");
  const groups = tvGroups();
  panel.textContent = "";
  const head = document.createElement("div");
  head.className = "tv-group-head";
  const h = document.createElement("h2");
  h.textContent = kind === "search" ? "搜索群組" : "數據源群組";
  head.appendChild(h);
  head.appendChild(tvBtn("＋ 新建群組", () => renderGroupEditor(panel, kind, null)));
  panel.appendChild(head);
  if (!plugins.length) {
    const p = document.createElement("p");
    p.className = "tv-group-empty";
    p.textContent = "尚未安裝數據源插件，先到插件中心匯入。";
    panel.appendChild(p);
    return;
  }
  if (!groups.length) {
    const p = document.createElement("p");
    p.className = "tv-group-empty";
    p.textContent = "還沒有群組。新建一個，把常用數據源圈在一起一起開關。";
    panel.appendChild(p);
  }
  groups.forEach((g) => {
    const members = plugins.filter((p) => g.pluginIds.includes(p.id));
    const row = document.createElement("div");
    row.className = "tv-group-row";
    const info = document.createElement("div");
    info.className = "tv-group-info";
    const name = document.createElement("strong");
    name.textContent = g.name;
    const sub = document.createElement("small");
    sub.textContent = members.length
      ? members.map((m) => m.name).join("、")
      : "成員插件已移除";
    info.appendChild(name);
    info.appendChild(sub);
    row.appendChild(info);
    if (kind === "search") {
      row.appendChild(tvBtn("套用到搜索", () => tvApplySearchGroup(g)));
      row.appendChild(tvBtn("取消套用", () => tvClearSearchScope()));
    } else {
      const anyOff = members.some((m) => !m.enabled);
      row.appendChild(tvBtn(anyOff ? "整組開啟" : "整組關閉", () => { void tvToggleGroupEnabled(g, anyOff); }));
    }
    row.appendChild(tvBtn("編輯", () => renderGroupEditor(panel, kind, g)));
    row.appendChild(tvBtn("刪除", () => {
      tvSaveGroups(tvGroups().filter((x) => x.id !== g.id));
      osd(`已刪除群組「${g.name}」`);
      refreshGroupPanels();
    }));
    panel.appendChild(row);
  });
}
function renderGroupEditor(panel: HTMLElement, kind: "search" | "profile", existing: TvGroup | null) {
  const plugins = tvPlugins().filter((p) => p.kind !== "resolver");
  panel.textContent = "";
  const h = document.createElement("h2");
  h.textContent = existing ? `編輯群組「${existing.name}」` : "新建群組";
  panel.appendChild(h);
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "tv-group-name";
  nameInput.placeholder = "群組名稱";
  nameInput.setAttribute("aria-label", "群組名稱");
  nameInput.value = existing ? existing.name : "";
  panel.appendChild(nameInput);
  const list = document.createElement("div");
  list.className = "tv-group-members";
  const checks = new Map<string, HTMLInputElement>();
  const ownerOf = new Map<string, TvGroup>();
  tvGroups().forEach((g) => g.pluginIds.forEach((id) => ownerOf.set(id, g)));
  plugins.forEach((p) => {
    const label = document.createElement("label");
    label.className = "tv-group-member";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!existing && existing.pluginIds.includes(p.id);
    checks.set(p.id, cb);
    const span = document.createElement("span");
    const owner = ownerOf.get(p.id);
    const other = owner && (!existing || owner.id !== existing.id) ? owner : null;
    span.textContent = p.name + (p.enabled ? "" : "（已關閉）")
      + (other ? `（屬「${other.name}」，勾選將移入本組）` : "");
    if (other) label.classList.add("tv-group-member-other");
    label.appendChild(cb);
    label.appendChild(span);
    list.appendChild(label);
  });
  panel.appendChild(list);
  const actions = document.createElement("div");
  actions.className = "tv-group-actions";
  actions.appendChild(tvBtn("保存群組", () => {
    const name = nameInput.value.trim();
    const ids = plugins.filter((p) => checks.get(p.id)?.checked).map((p) => p.id);
    if (!name) { osd("先填群組名稱"); nameInput.focus(); return; }
    if (!ids.length) { osd("至少勾一個數據源"); return; }
    /* 互斥：勾選的成員自動從其他群組移除 */
    const groups = tvGroups().map((g) => ({
      ...g,
      pluginIds: g.pluginIds.filter((id) => !ids.includes(id)),
    }));
    if (existing) {
      const i = groups.findIndex((g) => g.id === existing.id);
      if (i >= 0) groups[i] = { id: existing.id, name, pluginIds: ids };
      else groups.push({ id: existing.id, name, pluginIds: ids });
    } else {
      groups.push({ id: "g" + Date.now().toString(36), name, pluginIds: ids });
    }
    tvSaveGroups(groups);
    osd(`群組「${name}」已保存（${ids.length} 個數據源）`);
    refreshGroupPanels();
  }));
  actions.appendChild(tvBtn("取消", () => renderGroupPanel(panel, kind)));
  panel.appendChild(actions);
  nameInput.focus();
}
function refreshGroupPanels() {
  document.querySelectorAll<HTMLElement>("[data-tv-group-panel]").forEach((panel) => {
    renderGroupPanel(panel, panel.dataset.tvGroupPanel === "search" ? "search" : "profile");
  });
}
/* 搜索套用：點原生「多個來源」＋逐一勾選，React 狀態照常更新 */
function tvApplySearchGroup(g: TvGroup) {
  const names = new Set(tvPlugins().filter((p) => g.pluginIds.includes(p.id)).map((p) => p.name));
  if (!names.size) { osd("群組成員已移除，無法套用"); return; }
  const scope = document.querySelector<HTMLElement>(".legacy-search-page .hpp-scope");
  if (!scope) { osd("找不到搜索範圍設定，先打開右上角篩選"); return; }
  const multiBtn = Array.from(scope.querySelectorAll<HTMLButtonElement>(".refined-scope-segments button"))
    .find((b) => (b.textContent || "").includes("多个") || (b.textContent || "").includes("多個"));
  if (multiBtn && multiBtn.getAttribute("aria-pressed") !== "true") multiBtn.click();
  window.setTimeout(() => {
    let applied = 0;
    scope.querySelectorAll<HTMLLabelElement>(".hpp-scope-option").forEach((label) => {
      const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!input) return;
      const want = names.has((label.textContent || "").trim());
      if (input.checked !== want) input.click();
      if (want) applied++;
    });
    osd(applied ? `搜索範圍已套用群組「${g.name}」（${applied} 個來源）` : "套用失敗，來源清單未出現");
  }, 120);
}
function tvClearSearchScope() {
  const scope = document.querySelector<HTMLElement>(".legacy-search-page .hpp-scope");
  const allBtn = scope && Array.from(scope.querySelectorAll<HTMLButtonElement>(".refined-scope-segments button"))
    .find((b) => (b.textContent || "").includes("综合") || (b.textContent || "").includes("綜合"));
  if (allBtn) { allBtn.click(); osd("搜索範圍已回到綜合（全部來源）"); }
  else osd("找不到搜索範圍設定");
}
/* 我的整組開關：走本體同一個 enable IPC，完事派 hpp.changed 讓本體重載 */
async function tvToggleGroupEnabled(g: TvGroup, enable: boolean) {
  const members = tvPlugins().filter((p) => g.pluginIds.includes(p.id) && p.enabled !== enable);
  if (!members.length) { osd(`群組「${g.name}」已全部${enable ? "開啟" : "關閉"}`); return; }
  osd(`${enable ? "開啟" : "關閉"}群組「${g.name}」中…（${members.length} 個）`);
  let ok = 0;
  for (const m of members) {
    try {
      await invoke("hpp_manage", { action: "enable", params: { id: m.id, enabled: enable } });
      ok++;
    } catch { /* 單一插件失敗不擋整組，最後彙報 */ }
  }
  window.dispatchEvent(new Event("hpp.changed"));
  osd(`群組「${g.name}」${enable ? "開啟" : "關閉"}完成 ${ok}/${members.length}`);
  window.setTimeout(refreshGroupPanels, 600);
}
function tvGroupPanels() {
  const searchScroll = document.querySelector<HTMLElement>(".legacy-search-page .refined-search-scroll");
  if (searchScroll && !searchScroll.querySelector(':scope > [data-tv-group-panel="search"]')) {
    searchScroll.prepend(tvGroupPanel("search"));
  }
  const library = document.querySelector<HTMLElement>(".hpp-library-page .hpp-content");
  if (library && !library.querySelector(':scope > [data-tv-group-panel="profile"]')) {
    library.prepend(tvGroupPanel("profile"));
  }
  const pluginsPage = document.querySelector<HTMLElement>(".hpp-plugins-page .hpp-content");
  if (pluginsPage && !pluginsPage.querySelector(':scope > [data-tv-group-panel="profile"]')) {
    pluginsPage.prepend(tvGroupPanel("profile"));
  }
}

function enhancePages() {
  try { tvHomeShuffle(); } catch { /* 增強失敗不擋原 App */ }
  try { tvCategoryEnhance(); } catch { /* 同上 */ }
  try { tvGroupPanels(); } catch { /* 同上 */ }
}

/* 觸控或滑鼠操作時退出 TV 外觀放大（焦點框保留給鍵盤） */
window.addEventListener(
  "pointerdown",
  () => document.documentElement.classList.remove("tv-mode"),
  { passive: true },
);
