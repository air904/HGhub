#!/usr/bin/env node
/**
 * 把 `tauri android init` 生成的 Android 工程 patch 成 Android TV / 車機可用：
 * - 宣告 leanback 與 touchscreen 皆非必需（車機/電視沒有觸控也能裝）
 * - MainActivity 加 LEANBACK_LAUNCHER，TV 桌面看得到圖示
 * - 橫屏鎖定（車機與電視皆橫屏）
 * - 顯示名稱改為 "HGhub TV"，與手機版區分
 *
 * 冪等：可重複執行。必須在 android init 之後、android build 之前跑。
 * 注意 beforeBuildCommand 的 sync-android-network.mjs 也會改同一份
 * AndroidManifest.xml（加 networkSecurityConfig 與 LoginWebViewActivity），
 * 兩支腳本改的欄位不重疊，順序互換不影響。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(
  root,
  "src-tauri/gen/android/app/src/main/AndroidManifest.xml",
);

if (!existsSync(manifest)) {
  console.error("[tv] 找不到 AndroidManifest.xml，先跑 tauri android init");
  process.exit(1);
}

let xml = readFileSync(manifest, "utf8");
const before = xml;

// 1) uses-feature：leanback / touchscreen 非必需
for (const feature of ["android.software.leanback", "android.hardware.touchscreen"]) {
  if (!xml.includes(`android:name="${feature}"`)) {
    xml = xml.replace(
      /(<manifest\b[^>]*>)/,
      `$1\n    <uses-feature android:name="${feature}" android:required="false" />`,
    );
  }
}

// 2) MainActivity：橫屏 + LEANBACK_LAUNCHER
//    Tauri 模板的 MainActivity 宣告帶 android:name=".MainActivity"
xml = xml.replace(
  /(<activity\b[^>]*android:name="\.MainActivity"[^>]*?)(>|\/>)/,
  (m, head, tail) => {
    let out = head;
    if (/android:screenOrientation=/.test(out)) {
      out = out.replace(
        /android:screenOrientation="[^"]*"/,
        'android:screenOrientation="landscape"',
      );
    } else {
      out += ' android:screenOrientation="landscape"';
    }
    return out + tail;
  },
);

if (!xml.includes("android.intent.category.LEANBACK_LAUNCHER")) {
  // 加在既有 LAUNCHER category 旁邊（同一個 intent-filter）
  if (xml.includes("android.intent.category.LAUNCHER")) {
    xml = xml.replace(
      /(<category android:name="android\.intent\.category\.LAUNCHER"[^>]*\/>)/,
      '$1\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />',
    );
  } else {
    console.error("[tv] 找不到 LAUNCHER category，manifest 結構與預期不符");
    process.exit(1);
  }
}

// 3) 顯示名稱 HGhub TV（覆寫 application 的 android:label）
if (/android:label="[^"]*"/.test(xml)) {
  xml = xml.replace(/<application\b([^>]*?)android:label="[^"]*"/, '<application$1android:label="HGhub TV"');
} else {
  xml = xml.replace(/<application\b/, '<application android:label="HGhub TV"');
}

if (xml !== before) writeFileSync(manifest, xml);
console.log("[tv] AndroidManifest.xml 已 patch 為 TV/車機版");
