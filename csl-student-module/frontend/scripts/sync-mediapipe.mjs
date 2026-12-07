import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, '..');
const sourceDir = path.join(frontendRoot, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const destDir = path.join(frontendRoot, 'public', 'mediapipe', 'wasm');

const RUNTIME_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
];

if (!fs.existsSync(sourceDir)) {
  console.warn('[sync-mediapipe] node_modules/@mediapipe/tasks-vision/wasm not found; skipping asset sync.');
  process.exit(0);
}

fs.mkdirSync(destDir, { recursive: true });

let copied = 0;
for (const file of RUNTIME_FILES) {
  const src = path.join(sourceDir, file);
  const dst = path.join(destDir, file);
  if (!fs.existsSync(src)) {
    console.warn(`[sync-mediapipe] Missing ${src}`);
    continue;
  }
  const srcStat = fs.statSync(src);
  const needsCopy =
    !fs.existsSync(dst) || fs.statSync(dst).size !== srcStat.size;
  if (needsCopy) {
    fs.copyFileSync(src, dst);
    copied += 1;
  }
}

console.log(`[sync-mediapipe] Synced ${copied} updated MediaPipe WASM asset(s) to public/mediapipe/wasm/.`);
