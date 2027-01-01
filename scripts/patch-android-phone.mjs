#!/usr/bin/env node
/**
 * 把 `tauri android init` 生成的 Android 工程 patch 成手機版：
 * - 不鎖橫屏（screenOrientation=unspecified，跟隨系統旋轉）
 * - 顯示名稱 "HGhub Phone"，與 TV 版區分、可並存安裝
 * - 不加 leanback、不宣告 touchscreen 非必需（手機原生觸控）
 * 冪等。必須在 android init 之後、android build 之前跑。
 * 注意：applicationId 仍為 com.hghub.player，與 TV 版同機並存會衝突；
 * 手機只裝 Phone 版、KM1 只裝 TV 版即無此問題。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = join(root, "src-tauri/gen/android/app/src/main/AndroidManifest.xml");
if (!existsSync(manifest)) {
  console.error("[phone] 找不到 AndroidManifest.xml，先跑 tauri android init");
  process.exit(1);
}
let xml = readFileSync(manifest, "utf8");
const before = xml;

// 1) MainActivity 不鎖方向
xml = xml.replace(
  /(<activity\b[^>]*android:name="\.MainActivity"[^>]*?)(>|\/>)/,
  (m, head, tail) => {
    let out = head;
    if (/android:screenOrientation=/.test(out)) {
      out = out.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="unspecified"');
    } else {
      out += ' android:screenOrientation="unspecified"';
    }
    return out + tail;
  },
);

// 2) 顯示名稱 HGhub Phone
if (/android:label="[^"]*"/.test(xml)) {
  xml = xml.replace(/<application\b([^>]*?)android:label="[^"]*"/, '<application$1android:label="HGhub Phone"');
} else {
  xml = xml.replace(/<application\b/, '<application android:label="HGhub Phone"');
}

if (xml !== before) writeFileSync(manifest, xml);
console.log("[phone] AndroidManifest.xml 已 patch 為手機版");
