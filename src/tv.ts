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
  });
}).observe(document.documentElement, { childList: true, subtree: true });

enhance(document);
ensureFeedPager();

/* 觸控或滑鼠操作時退出 TV 外觀放大（焦點框保留給鍵盤） */
window.addEventListener(
  "pointerdown",
  () => document.documentElement.classList.remove("tv-mode"),
  { passive: true },
);
