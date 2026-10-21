// scripts/generate-icons.mjs — rasterise public/logo.svg into the PNG sizes a
// browser needs to offer Reflect as an installable app.
//
// The icons are generated, not hand-drawn, so the installed app can never
// drift from the logo in the header. Re-run after changing the logo:
//
//   node scripts/generate-icons.mjs
//
// Sizes and their purposes follow what Chrome (Android), Edge and iOS Safari
// actually ask for:
//   icon-192 / icon-512  — "any" purpose, transparent corners are fine
//   maskable-512         — Android adaptive icon: the safe zone is the middle
//                           80%, so the mark is scaled down on a solid plate
//   apple-touch-icon     — iOS forbids transparency; the square is composited
//                           on black, so the plate is opaque and full-bleed

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");

// The plate colour comes from the logo's own background rect, so the installed
// icon matches the app's chrome rather than inventing a second brand colour.
const PLATE = "#131316";

const TARGETS = [
  { file: "icon-192.png", size: 192, plate: false, scale: 1 },
  { file: "icon-512.png", size: 512, plate: false, scale: 1 },
  { file: "maskable-512.png", size: 512, plate: true, scale: 0.62 },
  { file: "apple-touch-icon.png", size: 180, plate: true, scale: 0.82 },
];

const svg = await readFile(path.join(publicDir, "logo.svg"), "utf8");
const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

const browser = await chromium.launch();
try {
  for (const target of TARGETS) {
    const page = await browser.newPage({
      viewport: { width: target.size, height: target.size },
      deviceScaleFactor: 1,
    });
    const mark = Math.round(target.size * target.scale);
    const offset = Math.round((target.size - mark) / 2);
    await page.setContent(`<!doctype html>
<html><body style="margin:0;width:${target.size}px;height:${target.size}px;overflow:hidden;
  background:${target.plate ? PLATE : "transparent"};">
  <img src="${dataUri}" width="${mark}" height="${mark}"
       style="position:absolute;left:${offset}px;top:${offset}px;" />
</body></html>`);
    const buffer = await page.screenshot({
      omitBackground: !target.plate,
      type: "png",
    });
    await writeFile(path.join(publicDir, target.file), buffer);
    await page.close();
    console.log(`wrote public/${target.file} (${target.size}x${target.size})`);
  }
} finally {
  await browser.close();
}
