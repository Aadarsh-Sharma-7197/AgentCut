import { kineticFont, motionAccents } from "@agentcut/shared";
import { spawn } from "child_process";
import crypto from "node:crypto";
import fs from "fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  computeMotionPlateLayout,
  motionPlateFrames, revealWidth,
  motionCountDuration,
  type MotionItem,
  type MotionLayoutMetrics,
  type RenderPlan
} from "@agentcut/shared";
import { getDataDir } from "../config/storage.js";
import { getFFmpegPath, validateFFmpegSafety } from "../utils/ffmpeg.js";

export interface PreparedMotionAsset {
  item: MotionItem;
  pngPath: string;
  count?: { steps: number; duration: number };
  layout: MotionLayoutMetrics;
  enterSec: number;
  exitSec: number;
  inputIdx: number;
}

const FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\arialbd.ttf",
  "C:\\Windows\\Fonts\\segoeuib.ttf",
  "C:\\Windows\\Fonts\\arial.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf"
];

function findSansBoldFont(): string | undefined {
  for (const candidate of FONT_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function getMotionCacheDir(): string {
  const dir = path.join(getDataDir(), "cache", "motion");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function escapeFFmpegFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/:/g, "\\:");
}

function runFFmpegPlateRender(args: string[], cwd: string): Promise<void> {
  validateFFmpegSafety(args);
  const binary = getFFmpegPath();
  return new Promise((resolve, reject) => {
    const proc = spawn(binary, args, { shell: false, cwd });
    let stderr = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) => reject(err));
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg motion plate generation failed (code ${code}): ${stderr.slice(-400)}`));
      }
    });
  });
}

/**
 * Generates (and caches by deterministic content hash) transparent RGBA PNG plates
 * for every active MotionItem in the RenderPlan. Temporary textfiles are cleaned up
 * automatically and never rely on shell/drawtext text= escaping.
 */
export async function prepareMotionAssets(
  plan: Pick<RenderPlan, "motionItems" | "settings" | "duration">
): Promise<Omit<PreparedMotionAsset, "inputIdx">[]> {
  const items = plan.motionItems;
  if (!items || items.length === 0) return [];

  const cacheDir = getMotionCacheDir();
  const width = plan.settings.width;
  const height = plan.settings.height;
  const fontPath = findSansBoldFont();
  const fontOpt = fontPath ? `:fontfile='${escapeFFmpegFilterPath(fontPath)}'` : "";

  const results: Omit<PreparedMotionAsset, "inputIdx">[] = [];

  for (const item of items) {
    if (item.start >= plan.duration || item.duration <= 0) continue;

    const layout = computeMotionPlateLayout(item, { width, height });
    const labels = motionPlateFrames(item);
    const cacheKey = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          v: 6, labels, layout,
          width,
          height,
          preset: item.preset,
          text: item.text,
          style: item.style,
          fontPath: fontPath ?? "default"
        })
      )
      .digest("hex")
      .slice(0, 24);

    const pngFileName = `plate-${cacheKey}.png`;
    const pngPath = path.join(cacheDir, pngFileName);

    if (!fs.existsSync(pngPath) || fs.statSync(pngPath).size === 0) {
      const files = labels.map(() => `txt-${randomUUID()}.txt`);
      const tmpPngName = `tmp-${randomUUID()}.png`;
      const tmpPngPath = path.join(cacheDir, tmpPngName);

      try {
        files.forEach((file,i) => fs.writeFileSync(path.join(cacheDir,file), labels[i], "utf8"));
        const trimH = Math.max(2, Math.round(layout.plateHeightPx * 0.06));
        const presetBoxes: string[] = [
          `drawbox=x=0:y=0:w=${layout.accentWidthPx}:h=${layout.plateHeightPx}:color=${item.style.accentColor}@1.0:t=fill`
        ];
        if (["number-reveal-v1","product-reveal-v1","keyword-sequence-v1"].includes(item.preset)) {
          presetBoxes.length=0;
        } else if (item.preset === "lower-third-v1") {
          presetBoxes.push(
            `drawbox=x=${layout.accentWidthPx}:y=${layout.plateHeightPx - trimH}:w=${layout.plateWidthPx - layout.accentWidthPx}:h=${trimH}:color=${item.style.accentColor}@0.9:t=fill`
          );
        } else {
          presetBoxes.push(
            `drawbox=x=0:y=0:w=${layout.plateWidthPx}:h=${layout.plateHeightPx}:color=white@0.16:t=1`
          );
        }
        const sweep = labels.flatMap((_,i)=>{

          const w=revealWidth(layout.plateWidthPx,i,labels.length-1);
          const enabled=`:enable='eq(n,${i})'`;
          const draw:string[]=[];
          if(labels.length>1 && item.preset==="product-reveal-v1" && w<layout.plateWidthPx){
            draw.push(`drawbox=x=${w}:y=0:w=${layout.plateWidthPx-w}:h=ih:color=${item.style.backgroundColor}:t=fill${enabled}`,
              `drawbox=x=${w}:y=0:w=${trimH}:h=ih:color=${item.style.accentColor}:t=fill${enabled}`);
          }
          for(const box of motionAccents(item.preset,layout.plateWidthPx,layout.plateHeightPx,i,labels.length-1)){
            draw.push(`drawbox=x=${box.x}:y=${box.y}:w=${box.w}:h=${box.h}:color=${item.style.accentColor}@${box.opacity}:t=fill${enabled}`);
          }
          return draw;
        });
        const vf = [
          "format=rgba",
          ...presetBoxes,
          ...files.map((file,i) => `drawtext=textfile=${file}:expansion=none${fontOpt}:fontcolor=${item.style.textColor}:fontsize=${kineticFont(layout.fontSizePx,i,labels.length-1)}:x=${labels.length>1?'(w-text_w)/2':layout.accentWidthPx + layout.paddingXPx}:y=(h-text_h)/2:enable='eq(n,${i})'`),
          ...sweep,
          ...(files.length > 1 ? [`tile=1x${files.length}`] : [])
        ].join(",");

        const args = [
          "-y",
          "-f",
          "lavfi",
          "-i",
          `color=c=${item.style.backgroundColor}@0.92:s=${layout.plateWidthPx}x${layout.plateHeightPx}:r=30:d=1,format=rgba`,
          "-vf",
          vf,
          "-frames:v",
          "1",
          tmpPngName
        ];

        await runFFmpegPlateRender(args, cacheDir);
        fs.renameSync(tmpPngPath, pngPath);
      } finally {
        for (const file of files) {
          try { fs.unlinkSync(path.join(cacheDir, file)); } catch {}
        }
        if (fs.existsSync(tmpPngPath)) {
          try { fs.unlinkSync(tmpPngPath); } catch {}
        }
      }
    }

    const enterSec = Math.max(0, Math.min(item.duration, item.animation.enterMs / 1000));
    const exitSec = Math.max(0, Math.min(item.duration - enterSec, item.animation.exitMs / 1000));

    results.push({
      item,
      pngPath,
      ...(labels.length > 1 ? { count: { steps: labels.length - 1, duration: motionCountDuration(item) } } : {}),
      layout,
      enterSec,
      exitSec
    });
  }

  return results;
}
