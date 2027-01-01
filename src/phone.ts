/* HGhub 手機專用版（觸控優先，乾淨版不預置內容源）
   保留 Alan 五項功能：首頁亂數、搜索群組互斥、分類排序記住、
   全跑馬燈、我的整組開關。拿掉遙控器空間導航與螢幕鍵盤，
   文字輸入用原生鍵盤；不鎖橫屏、正常字體。 */
import "./phone.css";
import { invoke } from "@tauri-apps/api/core";

let osdTimer = 0;
function osd(text: string) {
  let el = document.getElementById("phone-osd");
  if (!el) {
    el = document.createElement("div");
    el.id = "phone-osd";
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add("show");
  window.clearTimeout(osdTimer);
  osdTimer = window.setTimeout(() => el?.classList.remove("show"), 1300);
}

/* ================================================================
   Alan 2027-01-01 五項改版（DOM 增強，不改 App 本體、不預置內容源）
   1. 首頁亂數推播 2. 搜索群組 3. 分類排序按鈕
   4. 分類長名稱跑馬燈 5. 我的群組開關
   排序一律用 CSS order，不搬 React 子節點，避免卸載時出錯。
   ================================================================ */

interface PhonePlugin { id: string; name: string; enabled: boolean; kind: string }
interface PhoneGroup { id: string; name: string; pluginIds: string[] }
const PHONE_GROUPS_KEY = "hghub-phone.sourceGroups.v1";

function phonePlugins(): PhonePlugin[] {
  try {
    const raw = JSON.parse(localStorage.getItem("hpp.plugins") || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => p && p.meta && p.meta.id).map((p) => ({
      id: String(p.meta.id), name: String(p.meta.name || p.meta.id),
      enabled: p.enabled !== false, kind: String(p.meta.kind || "source"),
    }));
  } catch { return []; }
}
function phoneGroups(): PhoneGroup[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PHONE_GROUPS_KEY) || "[]");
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
function phoneSaveGroups(groups: PhoneGroup[]) {
  try { localStorage.setItem(PHONE_GROUPS_KEY, JSON.stringify(groups)); } catch { /* 存不了就只影響本次 */ }
}
function phoneShuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function phoneCards(container: HTMLElement): HTMLElement[] {
  return Array.from(container.children).filter((el): el is HTMLElement =>
    el instanceof HTMLElement && (el.classList.contains("hpp-media-card") || el.classList.contains("legacy-row-card")));
}
/* 上架時間判斷：盡量解析卡片文字裡的完整日期，退而求其次年月、年份；解析不到回 0（排序時放最後） */
function phoneCardDate(card: HTMLElement): number {
  const text = card.textContent || "";
  let m = text.match(/(20\d{2}|19\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = text.match(/(20\d{2}|19\d{2})[-/.年](\d{1,2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, 1);
  m = text.match(/(19|20)\d{2}/);
  return m ? Date.UTC(parseInt(m[0], 10), 0, 1) : 0;
}
type PhoneSortMode = "new" | "old" | "random" | "restore";
const PHONE_SORT_KEY = "hghub-phone.categorySort.v1";
function phoneSortPrefs(): Record<string, PhoneSortMode> {
  try {
    const raw = JSON.parse(localStorage.getItem(PHONE_SORT_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}
function phoneSaveSortPref(key: string, mode: PhoneSortMode) {
  try {
    const prefs = phoneSortPrefs();
    if (mode === "restore") delete prefs[key];
    else prefs[key] = mode;
    localStorage.setItem(PHONE_SORT_KEY, JSON.stringify(prefs));
  } catch { /* 存不了就只影響本次 */ }
}
function phoneSortKey(container: HTMLElement): string {
  const block = container.closest(".hpp-category-preview");
  const heading = block?.querySelector(".legacy-category-heading")?.textContent?.trim();
  if (heading) return "block:" + heading;
  const page = container.closest(".hpp-category-page");
  const grids = page ? Array.from(page.querySelectorAll(".hpp-cards")) : [];
  const title = page?.querySelector("h1,h2")?.textContent?.trim() || "category";
  return `grid:${title}:${grids.indexOf(container)}`;
}
function phoneSortCards(container: HTMLElement, mode: PhoneSortMode) {
  const cards = phoneCards(container);
  container.dataset.phoneSortApplied = mode + ":" + cards.length;
  if (mode === "restore") { cards.forEach((c) => { c.style.order = ""; }); return; }
  const indexed = cards.map((c, i) => ({ c, i, d: phoneCardDate(c) }));
  if (mode === "random") {
    phoneShuffle(indexed).forEach((x, pos) => { x.c.style.order = String(pos); });
  } else {
    indexed.sort((a, b) => {
      if (!a.d && !b.d) return a.i - b.i;
      if (!a.d) return 1;
      if (!b.d) return -1;
      return (mode === "new" ? b.d - a.d : a.d - b.d) || a.i - b.i;
    }).forEach((x, pos) => { x.c.style.order = String(pos); });
  }
}
function phoneBtn(label: string, fn: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "phone-enhance-btn";
  b.textContent = label;
  b.addEventListener("click", fn);
  return b;
}

/* ---- 1. 首頁亂數推播 ---- */
function phoneHomeShuffle() {
  document.querySelectorAll<HTMLElement>(".hpp-home-source .hpp-section").forEach((section) => {
    const cardsBox = section.querySelector<HTMLElement>(".hpp-cards");
    if (!cardsBox) return;
    const count = phoneCards(cardsBox).length;
    if (count > 1 && section.dataset.phoneShuffledFor !== String(count)) {
      section.dataset.phoneShuffledFor = String(count);
      phoneSortCards(cardsBox, "random");
    }
    const title = section.querySelector<HTMLElement>(".hpp-section-title");
    if (title && !title.querySelector(".phone-shuffle-btn")) {
      const b = phoneBtn("🎲 亂數推播", () => { phoneSortCards(cardsBox, "random"); osd("已亂數重排"); });
      b.classList.add("phone-shuffle-btn");
      title.appendChild(b);
    }
  });
  /* 沉浸式首頁佇列本體已逐批 shuffle，DOM 摸不到佇列；
     在 Feed pager 加亂數跳支，走原上下切換邏輯隨機前進 3–10 支。 */
  const feed = phoneFeedRoot();
  if (feed && !document.querySelector(".phone-feed-random")) {
    const b = phoneBtn("🎲", () => phoneFeedRandomJump());
    b.classList.add("phone-feed-random");
    b.setAttribute("aria-label", "亂數跳一支");
    document.body.appendChild(b);
  }
}
function phoneFeedRoot(): HTMLElement | null {
  const roots = Array.from(document.querySelectorAll<HTMLElement>(".hg-player-ui.mode-preview"));
  for (let i = roots.length - 1; i >= 0; i--) {
    const r = roots[i].getBoundingClientRect();
    if (r.width < 200 || r.height < 100) continue;
    if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
    if (getComputedStyle(roots[i]).visibility === "hidden") continue;
    return roots[i];
  }
  return null;
}
function phoneFeedTitle(root: HTMLElement): string {
  return root.querySelector(".hg-preview-copy h1")?.textContent?.trim() || "";
}
let phoneJumping = false;
function phoneFeedRandomJump() {
  if (phoneJumping) return;
  const root = phoneFeedRoot();
  if (!root) return;
  phoneJumping = true;
  const steps = 3 + Math.floor(Math.random() * 8);
  let done = 0;
  osd("亂數推播中…");
  const timer = window.setInterval(() => {
    const r = phoneFeedRoot();
    if (!r || done >= steps) {
      window.clearInterval(timer);
      phoneJumping = false;
      if (r) osd("🎲 " + (phoneFeedTitle(r) || "亂數推播"));
      return;
    }
    done++;
    r.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  }, 720);
}

/* ---- 3+4. 分類排序按鈕與長名稱跑馬燈 ---- */
function phoneSortBar(container: HTMLElement): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "phone-sort-bar";
  bar.setAttribute("aria-label", "排序");
  const key = phoneSortKey(container);
  const defs: Array<[PhoneSortMode, string, string]> = [
    ["new", "最新", "依上架時間：最新在前（已記住）"],
    ["old", "最舊", "依上架時間：最舊在前（已記住）"],
    ["random", "🎲 亂數", "已亂數排序（已記住）"],
    ["restore", "還原", "已還原原始排序"],
  ];
  const paint = () => {
    const cur = phoneSortPrefs()[key];
    bar.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      const on = b.dataset.phoneSortMode === cur;
      b.classList.toggle("phone-sort-on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  };
  defs.forEach(([mode, label, msg]) => {
    const b = phoneBtn(label, () => {
      phoneSortCards(container, mode);
      phoneSaveSortPref(key, mode);
      paint();
      osd(msg);
    });
    b.dataset.phoneSortMode = mode;
    bar.appendChild(b);
  });
  paint();
  return bar;
}
/* 進頁自動套用記住的排序；卡片數變了（非同步載入）就重套一次 */
function phoneApplySavedSort(container: HTMLElement) {
  const mode = phoneSortPrefs()[phoneSortKey(container)];
  if (!mode) return;
  if (container.dataset.phoneSortApplied === mode + ":" + phoneCards(container).length) return;
  phoneSortCards(container, mode);
}
function phoneCategoryEnhance() {
  const page = document.querySelector<HTMLElement>(".hpp-category-page");
  if (!page) return;
  page.querySelectorAll<HTMLElement>(".hpp-category-preview").forEach((block) => {
    const strip = block.querySelector<HTMLElement>(".hpp-preview-strip");
    if (!strip) return;
    if (!block.querySelector(":scope > .phone-sort-bar")) {
      const heading = block.querySelector<HTMLElement>(".legacy-category-heading");
      if (heading && heading.parentElement === block) heading.after(phoneSortBar(strip));
      else block.prepend(phoneSortBar(strip));
    }
    phoneApplySavedSort(strip);
  });
  page.querySelectorAll<HTMLElement>(".hpp-cards").forEach((grid) => {
    if (phoneCards(grid).length < 2) return;
    if (!grid.previousElementSibling?.classList.contains("phone-sort-bar")) {
      grid.before(phoneSortBar(grid));
    }
    phoneApplySavedSort(grid);
  });
  /* 跑馬燈全跑（Alan 定版）：所有分類卡片名稱都跑，overflow hidden 限制在方格內；
     溢出跑完整距離，沒溢出小幅來回 */
  page.querySelectorAll<HTMLElement>(".hpp-media-card strong, .legacy-row-card .clamp-1").forEach((el) => {
    if (el.dataset.phoneMarquee) return;
    const text = el.textContent || "";
    if (!text.trim()) return;
    el.dataset.phoneMarquee = "1";
    el.classList.add("phone-marquee");
    const inner = document.createElement("span");
    inner.className = "phone-marquee-inner";
    inner.textContent = text;
    el.textContent = "";
    el.appendChild(inner);
    const dist = inner.scrollWidth - el.clientWidth;
    if (dist > 4) {
      inner.style.setProperty("--phone-marquee-dist", `-${dist + 12}px`);
      inner.style.animationDuration = `${Math.max(4, dist / 28)}s`;
    } else {
      inner.style.setProperty("--phone-marquee-dist", "8px");
      inner.style.animationDuration = "6s";
    }
  });
}

/* ---- 2+5. 插件數據源群組 ---- */
function phoneGroupPanel(kind: "search" | "profile"): HTMLElement {
  const panel = document.createElement("section");
  panel.className = "phone-group-panel";
  panel.dataset.phoneGroupPanel = kind;
  renderGroupPanel(panel, kind);
  return panel;
}
function renderGroupPanel(panel: HTMLElement, kind: "search" | "profile") {
  const plugins = phonePlugins().filter((p) => p.kind !== "resolver");
  const groups = phoneGroups();
  panel.textContent = "";
  const head = document.createElement("div");
  head.className = "phone-group-head";
  const h = document.createElement("h2");
  h.textContent = kind === "search" ? "搜索群組" : "數據源群組";
  head.appendChild(h);
  head.appendChild(phoneBtn("＋ 新建群組", () => renderGroupEditor(panel, kind, null)));
  panel.appendChild(head);
  if (!plugins.length) {
    const p = document.createElement("p");
    p.className = "phone-group-empty";
    p.textContent = "尚未安裝數據源插件，先到插件中心匯入。";
    panel.appendChild(p);
    return;
  }
  if (!groups.length) {
    const p = document.createElement("p");
    p.className = "phone-group-empty";
    p.textContent = "還沒有群組。新建一個，把常用數據源圈在一起一起開關。";
    panel.appendChild(p);
  }
  groups.forEach((g) => {
    const members = plugins.filter((p) => g.pluginIds.includes(p.id));
    const row = document.createElement("div");
    row.className = "phone-group-row";
    const info = document.createElement("div");
    info.className = "phone-group-info";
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
      row.appendChild(phoneBtn("套用到搜索", () => phoneApplySearchGroup(g)));
      row.appendChild(phoneBtn("取消套用", () => phoneClearSearchScope()));
    } else {
      const anyOff = members.some((m) => !m.enabled);
      row.appendChild(phoneBtn(anyOff ? "整組開啟" : "整組關閉", () => { void phoneToggleGroupEnabled(g, anyOff); }));
    }
    row.appendChild(phoneBtn("編輯", () => renderGroupEditor(panel, kind, g)));
    row.appendChild(phoneBtn("刪除", () => {
      phoneSaveGroups(phoneGroups().filter((x) => x.id !== g.id));
      osd(`已刪除群組「${g.name}」`);
      refreshGroupPanels();
    }));
    panel.appendChild(row);
  });
}
function renderGroupEditor(panel: HTMLElement, kind: "search" | "profile", existing: PhoneGroup | null) {
  const plugins = phonePlugins().filter((p) => p.kind !== "resolver");
  panel.textContent = "";
  const h = document.createElement("h2");
  h.textContent = existing ? `編輯群組「${existing.name}」` : "新建群組";
  panel.appendChild(h);
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "phone-group-name";
  nameInput.placeholder = "群組名稱";
  nameInput.setAttribute("aria-label", "群組名稱");
  nameInput.value = existing ? existing.name : "";
  panel.appendChild(nameInput);
  const list = document.createElement("div");
  list.className = "phone-group-members";
  const checks = new Map<string, HTMLInputElement>();
  const ownerOf = new Map<string, PhoneGroup>();
  phoneGroups().forEach((g) => g.pluginIds.forEach((id) => ownerOf.set(id, g)));
  plugins.forEach((p) => {
    const label = document.createElement("label");
    label.className = "phone-group-member";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!existing && existing.pluginIds.includes(p.id);
    checks.set(p.id, cb);
    const span = document.createElement("span");
    const owner = ownerOf.get(p.id);
    const other = owner && (!existing || owner.id !== existing.id) ? owner : null;
    span.textContent = p.name + (p.enabled ? "" : "（已關閉）")
      + (other ? `（屬「${other.name}」，勾選將移入本組）` : "");
    if (other) label.classList.add("phone-group-member-other");
    label.appendChild(cb);
    label.appendChild(span);
    list.appendChild(label);
  });
  panel.appendChild(list);
  const actions = document.createElement("div");
  actions.className = "phone-group-actions";
  actions.appendChild(phoneBtn("保存群組", () => {
    const name = nameInput.value.trim();
    const ids = plugins.filter((p) => checks.get(p.id)?.checked).map((p) => p.id);
    if (!name) { osd("先填群組名稱"); nameInput.focus(); return; }
    if (!ids.length) { osd("至少勾一個數據源"); return; }
    /* 互斥：勾選的成員自動從其他群組移除 */
    const groups = phoneGroups().map((g) => ({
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
    phoneSaveGroups(groups);
    osd(`群組「${name}」已保存（${ids.length} 個數據源）`);
    refreshGroupPanels();
  }));
  actions.appendChild(phoneBtn("取消", () => renderGroupPanel(panel, kind)));
  panel.appendChild(actions);
  nameInput.focus();
}
function refreshGroupPanels() {
  document.querySelectorAll<HTMLElement>("[data-phone-group-panel]").forEach((panel) => {
    renderGroupPanel(panel, panel.dataset.phoneGroupPanel === "search" ? "search" : "profile");
  });
}
/* 搜索套用：點原生「多個來源」＋逐一勾選，React 狀態照常更新 */
function phoneApplySearchGroup(g: PhoneGroup) {
  const names = new Set(phonePlugins().filter((p) => g.pluginIds.includes(p.id)).map((p) => p.name));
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
function phoneClearSearchScope() {
  const scope = document.querySelector<HTMLElement>(".legacy-search-page .hpp-scope");
  const allBtn = scope && Array.from(scope.querySelectorAll<HTMLButtonElement>(".refined-scope-segments button"))
    .find((b) => (b.textContent || "").includes("综合") || (b.textContent || "").includes("綜合"));
  if (allBtn) { allBtn.click(); osd("搜索範圍已回到綜合（全部來源）"); }
  else osd("找不到搜索範圍設定");
}
/* 我的整組開關：走本體同一個 enable IPC，完事派 hpp.changed 讓本體重載 */
async function phoneToggleGroupEnabled(g: PhoneGroup, enable: boolean) {
  const members = phonePlugins().filter((p) => g.pluginIds.includes(p.id) && p.enabled !== enable);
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
function phoneGroupPanels() {
  const searchScroll = document.querySelector<HTMLElement>(".legacy-search-page .refined-search-scroll");
  if (searchScroll && !searchScroll.querySelector(':scope > [data-phone-group-panel="search"]')) {
    searchScroll.prepend(phoneGroupPanel("search"));
  }
  const library = document.querySelector<HTMLElement>(".hpp-library-page .hpp-content");
  if (library && !library.querySelector(':scope > [data-phone-group-panel="profile"]')) {
    library.prepend(phoneGroupPanel("profile"));
  }
  const pluginsPage = document.querySelector<HTMLElement>(".hpp-plugins-page .hpp-content");
  if (pluginsPage && !pluginsPage.querySelector(':scope > [data-phone-group-panel="profile"]')) {
    pluginsPage.prepend(phoneGroupPanel("profile"));
  }
}

function enhancePages() {
  try { phoneHomeShuffle(); } catch { /* 增強失敗不擋原 App */ }
  try { phoneCategoryEnhance(); } catch { /* 同上 */ }
  try { phoneGroupPanels(); } catch { /* 同上 */ }
}


/* DOM 變化時補增強（React 換頁/非同步載入） */
let phoneTimer = 0;
const phoneObserver = new MutationObserver(() => {
  window.clearTimeout(phoneTimer);
  phoneTimer = window.setTimeout(enhancePages, 300);
});
function phoneStart() {
  enhancePages();
  phoneObserver.observe(document.body, { childList: true, subtree: true });
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", phoneStart);
} else {
  phoneStart();
}
