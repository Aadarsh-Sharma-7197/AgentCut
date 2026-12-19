import type { Timeline } from "./types.js";
import { validateTimeline } from "./validation.js";
import { generateId } from "./operations.js";
import { areTimelinesEquivalent } from "./history.js";

export type MotionKind = "callout";
export type MotionPreset =
  | "key-idea-v1"
  | "number-reveal-v1"
  | "lower-third-v1"
  | "product-reveal-v1"
  | "keyword-sequence-v1";

export const SUPPORTED_MOTION_KINDS: readonly MotionKind[] = ["callout"] as const;
export const SUPPORTED_MOTION_PRESETS: readonly MotionPreset[] = [
  "key-idea-v1",
  "number-reveal-v1",
  "lower-third-v1",
  "product-reveal-v1",
  "keyword-sequence-v1"
] as const;
export const MAX_MOTION_TEXT_LENGTH = 48;

export interface MotionPresetMeta {
  id: MotionPreset;
  label: string;
  description: string;
  defaultPosition: MotionPosition;
  defaultStyle: MotionStyle;
  defaultAnimation: MotionAnimation;
}

export const MOTION_PRESET_METADATA: readonly MotionPresetMeta[] = [
  {
    id: "key-idea-v1",
    label: "Key Idea Callout",
    description: "Top insight plate with gold accent bar",
    defaultPosition: { x: 0.5, y: 0.18 },
    defaultStyle: { textColor: "#f8fafc", accentColor: "#f5c451", backgroundColor: "#111613" },
    defaultAnimation: { enterMs: 240, exitMs: 180 }
  },
  {
    id: "number-reveal-v1",
    label: "Animated Statistic",
    description: "Count up with a segmented progress bar",
    defaultPosition: { x: 0.5, y: 0.2 },
    defaultStyle: { textColor: "#f8fafc", accentColor: "#38bdf8", backgroundColor: "#0f172a" },
    defaultAnimation: { enterMs: 280, exitMs: 180 }
  },
  {
    id: "lower-third-v1",
    label: "Lower Third",
    description: "Editorial speaker or section identifier",
    defaultPosition: { x: 0.3, y: 0.78 },
    defaultStyle: { textColor: "#f8fafc", accentColor: "#4ade80", backgroundColor: "#111827" },
    defaultAnimation: { enterMs: 240, exitMs: 200 }
  },
  {
    id: "product-reveal-v1",
    label: "Product Reveal",
    description: "Brand reveal with expanding corner brackets",
    defaultPosition: { x: 0.5, y: 0.2 },
    defaultStyle: { textColor: "#ffffff", accentColor: "#a855f7", backgroundColor: "#14111d" },
    defaultAnimation: { enterMs: 300, exitMs: 200 }
  },
  {
    id: "keyword-sequence-v1",
    label: "Keyword Highlight",
    description: "Words appear in sequence with a moving underline",
    defaultPosition: { x: 0.5, y: 0.22 },
    defaultStyle: { textColor: "#f8fafc", accentColor: "#fb7185", backgroundColor: "#18131a" },
    defaultAnimation: { enterMs: 200, exitMs: 160 }
  }
] as const;

export function getMotionPresetMeta(preset?: MotionPreset): MotionPresetMeta {
  return MOTION_PRESET_METADATA.find((p) => p.id === preset) ?? MOTION_PRESET_METADATA[0];
}

export interface MotionPosition {
  x: number; // Normalized [0, 1] center X within output canvas
  y: number; // Normalized [0, 1] center Y within output canvas
}

export interface MotionStyle {
  textColor: string;
  accentColor: string;
  backgroundColor: string;
}

export interface MotionAnimation {
  enterMs: number;
  exitMs: number;
}

export interface MotionItem {
  id: string;
  kind: MotionKind;
  preset: MotionPreset;
  start: number;
  duration: number;
  text: string;
  position: MotionPosition;
  style: MotionStyle;
  animation: MotionAnimation;
}

export const KEY_IDEA_V1_DEFAULTS: Omit<MotionItem, "id" | "start" | "text"> = {
  kind: "callout",
  preset: "key-idea-v1",
  duration: 2.4,
  position: { x: 0.5, y: 0.18 },
  style: {
    textColor: "#f8fafc",
    accentColor: "#f5c451",
    backgroundColor: "#111613"
  },
  animation: {
    enterMs: 240,
    exitMs: 180
  }
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const ALLOWED_MOTION_KEYS = new Set([
  "id", "kind", "preset", "start", "duration", "text", "position", "style", "animation"
]);
const ALLOWED_POSITION_KEYS = new Set(["x", "y"]);
const ALLOWED_STYLE_KEYS = new Set(["textColor", "accentColor", "backgroundColor"]);
const ALLOWED_ANIM_KEYS = new Set(["enterMs", "exitMs"]);

export interface MotionValidationError {
  path: string;
  message: string;
}

export function sanitizeMotionText(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, " ").replace(/<[^>]*>/g, "").trim();
}

export function validateMotionItem(
  raw: unknown,
  options?: { sequenceDuration?: number; canvasWidth?: number; canvasHeight?: number; pathPrefix?: string }
): MotionValidationError[] {
  const errors: MotionValidationError[] = [];
  const prefix = options?.pathPrefix || "motionItem";

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errors.push({ path: prefix, message: "Motion item must be a non-null object." });
    return errors;
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_MOTION_KEYS.has(key)) {
      errors.push({ path: `${prefix}.${key}`, message: `Unsupported motion property '${key}'.` });
    }
  }

  if (typeof obj.id !== "string" || !obj.id.trim()) {
    errors.push({ path: `${prefix}.id`, message: "Motion item requires a non-empty string id." });
  }
  if (typeof obj.kind !== "string" || !SUPPORTED_MOTION_KINDS.includes(obj.kind as MotionKind)) {
    errors.push({ path: `${prefix}.kind`, message: `Unsupported motion kind '${String(obj.kind)}'.` });
  }
  if (typeof obj.preset !== "string" || !SUPPORTED_MOTION_PRESETS.includes(obj.preset as MotionPreset)) {
    errors.push({ path: `${prefix}.preset`, message: `Unsupported motion preset '${String(obj.preset)}'.` });
  }

  if (typeof obj.text !== "string") {
    errors.push({ path: `${prefix}.text`, message: "Motion text must be a string." });
  } else {
    const trimmed = obj.text.trim();
    if (!trimmed) {
      errors.push({ path: `${prefix}.text`, message: "Motion text cannot be empty." });
    } else if (trimmed.length > MAX_MOTION_TEXT_LENGTH) {
      errors.push({
        path: `${prefix}.text`,
        message: `Motion text must be at most ${MAX_MOTION_TEXT_LENGTH} characters (got ${trimmed.length}).`
      });
    } else if (/[\r\n<>]/.test(trimmed) || /[\u0000-\u001F\u007F]/.test(trimmed)) {
      errors.push({
        path: `${prefix}.text`,
        message: "Motion text must be single-line plain text without control or markup characters."
      });
    }
  }

  if (typeof obj.start !== "number" || !Number.isFinite(obj.start) || obj.start < 0) {
    errors.push({ path: `${prefix}.start`, message: "Motion start time must be a finite number >= 0." });
  }
  if (typeof obj.duration !== "number" || !Number.isFinite(obj.duration) || obj.duration <= 0.1 || obj.duration > 60) {
    errors.push({ path: `${prefix}.duration`, message: "Motion duration must be between 0.1 and 60 seconds." });
  }
  if (
    options?.sequenceDuration !== undefined &&
    options.sequenceDuration > 0 &&
    typeof obj.start === "number" &&
    typeof obj.duration === "number" &&
    Number.isFinite(obj.start) &&
    Number.isFinite(obj.duration) &&
    obj.start + obj.duration > options.sequenceDuration + 0.001
  ) {
    errors.push({
      path: `${prefix}.duration`,
      message: `Motion item end (${(obj.start + obj.duration).toFixed(2)}s) exceeds sequence duration (${options.sequenceDuration.toFixed(2)}s).`
    });
  }

  // Position validation (0..1 safe bounds)
  if (!obj.position || typeof obj.position !== "object" || Array.isArray(obj.position)) {
    errors.push({ path: `${prefix}.position`, message: "Motion position must be an object with x and y." });
  } else {
    const pos = obj.position as Record<string, unknown>;
    for (const k of Object.keys(pos)) {
      if (!ALLOWED_POSITION_KEYS.has(k)) {
        errors.push({ path: `${prefix}.position.${k}`, message: `Unsupported position property '${k}'.` });
      }
    }
    if (typeof pos.x !== "number" || !Number.isFinite(pos.x) || pos.x < 0.04 || pos.x > 0.96) {
      errors.push({ path: `${prefix}.position.x`, message: "Position x must be between 0.04 and 0.96 within canvas." });
    }
    if (typeof pos.y !== "number" || !Number.isFinite(pos.y) || pos.y < 0.05 || pos.y > 0.95) {
      errors.push({ path: `${prefix}.position.y`, message: "Position y must be between 0.05 and 0.95 within canvas." });
    }
  }

  // Style validation
  if (!obj.style || typeof obj.style !== "object" || Array.isArray(obj.style)) {
    errors.push({ path: `${prefix}.style`, message: "Motion style must be an object." });
  } else {
    const st = obj.style as Record<string, unknown>;
    for (const k of Object.keys(st)) {
      if (!ALLOWED_STYLE_KEYS.has(k)) {
        errors.push({ path: `${prefix}.style.${k}`, message: `Unsupported style property '${k}'.` });
      }
    }
    for (const colorKey of ["textColor", "accentColor", "backgroundColor"] as const) {
      const val = st[colorKey];
      if (typeof val !== "string" || !HEX_COLOR_RE.test(val)) {
        errors.push({ path: `${prefix}.style.${colorKey}`, message: `${colorKey} must be a #RRGGBB hex color.` });
      }
    }
  }

  // Animation validation
  if (!obj.animation || typeof obj.animation !== "object" || Array.isArray(obj.animation)) {
    errors.push({ path: `${prefix}.animation`, message: "Motion animation must be an object." });
  } else {
    const anim = obj.animation as Record<string, unknown>;
    for (const k of Object.keys(anim)) {
      if (!ALLOWED_ANIM_KEYS.has(k)) {
        errors.push({ path: `${prefix}.animation.${k}`, message: `Unsupported animation property '${k}'.` });
      }
    }
    const enterMs = anim.enterMs;
    const exitMs = anim.exitMs;
    if (typeof enterMs !== "number" || !Number.isFinite(enterMs) || enterMs < 0 || enterMs > 5000) {
      errors.push({ path: `${prefix}.animation.enterMs`, message: "enterMs must be between 0 and 5000 ms." });
    }
    if (typeof exitMs !== "number" || !Number.isFinite(exitMs) || exitMs < 0 || exitMs > 5000) {
      errors.push({ path: `${prefix}.animation.exitMs`, message: "exitMs must be between 0 and 5000 ms." });
    }
    if (
      typeof enterMs === "number" &&
      typeof exitMs === "number" &&
      typeof obj.duration === "number" &&
      Number.isFinite(enterMs) &&
      Number.isFinite(exitMs) &&
      Number.isFinite(obj.duration) &&
      enterMs + exitMs > obj.duration * 1000 + 1
    ) {
      errors.push({
        path: `${prefix}.animation`,
        message: "Combined entrance and exit duration cannot exceed total motion item duration."
      });
    }
  }

  return errors;
}

export function validateMotionItems(
  items: unknown,
  options?: { sequenceDuration?: number; canvasWidth?: number; canvasHeight?: number }
): MotionValidationError[] {
  if (items === undefined) return [];
  if (!Array.isArray(items)) {
    return [{ path: "settings.motionItems", message: "motionItems must be an array." }];
  }
  const errors: MotionValidationError[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    errors.push(
      ...validateMotionItem(item, {
        ...options,
        pathPrefix: `settings.motionItems[${i}]`
      })
    );
    if (item && typeof item === "object" && typeof (item as MotionItem).id === "string") {
      const id = (item as MotionItem).id;
      if (seenIds.has(id)) {
        errors.push({ path: `settings.motionItems[${i}].id`, message: `Duplicate motion item id '${id}'.` });
      }
      seenIds.add(id);
    }
  }
  return errors;
}

export interface MotionLayoutMetrics {
  plateWidthPx: number;
  plateHeightPx: number;
  fontSizePx: number;
  accentWidthPx: number;
  accentHeightPx: number;
  paddingXPx: number;
  paddingYPx: number;
  baseLeftPx: number;
  baseTopPx: number;
  fontScaleWarning?: string;
}

export interface EvaluatedMotionState {
  visible: boolean;
  progress: number;
  enterProgress: number;
  exitProgress: number;
  opacity: number;
  xPx: number;
  yPx: number;
  translateXPx: number;
  metrics: MotionLayoutMetrics;
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function easeInCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * clamped;
}

/**
 * Computes static card layout metrics scaled cleanly to the output canvas dimensions,
 * clamping horizontally so the graphic stays inside the safe canvas area.
 */
/** Only animate standalone positive counts. Leave dates, ranges and decimals intact. */
export function motionCountFrames(item: MotionItem): string[] {
  const match = item.preset === "number-reveal-v1" && item.animation.enterMs > 0
    ? /^([1-9]\d{0,6})(\s*(?:lakhs?|crores?|million|billion|thousand|%)?\+?)$/i.exec(item.text) : null;
  if (!match || (!match[2] && /^(19|20)\d\d$/.test(match[1]))) return [item.text];
  const target = Number(match[1]);
  const steps = Math.min(8, target);
  return Array.from({ length: steps + 1 }, (_, i) =>
    String(Math.floor(target * (1 - (1 - i / steps) ** 2))) + match[2]);
}

export function motionCountDuration(item: MotionItem): number {
  if(item.preset==="product-reveal-v1")return Math.min(item.duration*0.45,item.animation.enterMs/1000*1.5);
  return Math.min(0.56, item.duration * 0.4);
}

export function motionPlateFrames(item: MotionItem): string[] {
  if(item.animation.enterMs>0 && item.preset==="keyword-sequence-v1"){
    const words=item.text.trim().split(/\s+/);
    const count=Math.min(8,words.length);
    return Array.from({length:count},(_,i)=>i===count-1?item.text:words.slice(0,Math.ceil((i+1)*words.length/count)).join(" "));
  }
  return item.preset==="product-reveal-v1" && item.animation.enterMs>0
    ? Array<string>(13).fill(item.text) : motionCountFrames(item);
}

// Center each changing glyph run on the fixed plate. Ease from a smaller
// baseline to full size without exceeding the measured glyph bounds.
// The SVG preview and FFmpeg sprite renderer consume identical pixel geometry.
export function motionAccents(preset:MotionPreset,width:number,height:number,step:number,steps:number){
  const line=Math.max(2,Math.round(height*0.045));
  const progress=steps?Math.max(0,Math.min(1,step/steps)):1;
  const boxes:{x:number;y:number;w:number;h:number;opacity:number}[]=[];
  function box(x:number,y:number,w:number,h:number,opacity=1){
    if(w>0 && h>0)boxes.push({x,y,w,h,opacity});
  }
  if(preset==="number-reveal-v1"){
    const pitch=Math.floor(width/12),gap=Math.max(1,Math.floor(pitch*0.1));
    for(let i=0;i<12;i++)box(Math.floor((width-12*pitch+gap)/2)+i*pitch,height-line,pitch-gap,line,
      i<Math.round(12*(1-(1-progress)**2))?1:0.2);
  }else if(preset==="product-reveal-v1"){
    const arm=Math.round(Math.min(height*0.32,width*0.2)*(1-(1-progress)**3));
    for(const x of [0,width-arm])for(const y of [0,height-line])box(x,y,arm,line);
    for(const x of [0,width-line])for(const y of [line,height-arm])box(x,y, line,arm-line);
  }else if(preset==="keyword-sequence-v1"){
    box(0,height-line,Math.round(width*(step+1)/(steps+1)),line);
  }
  return boxes;
}

export function kineticFont(size:number, step:number, steps:number) {
  return steps ? Math.round(size*(1-0.24*(1-step/steps)**3)) : size;
}

export function revealWidth(width:number, step:number, steps:number) {
  return steps ? Math.round(width*(1-(1-step/steps)**2)) : width;
}

export function motionStepAt(item:MotionItem,time:number,steps:number) {
  const duration=motionCountDuration(item);
  return duration>0 ? Math.floor(steps*Math.max(0,Math.min(1,(time-item.start)/duration))) : steps;
}

export function motionLabelAt(item: MotionItem, time: number): string {
  const frames = motionPlateFrames(item);
  return frames[motionStepAt(item,time,frames.length-1)] ?? item.text;
}

export function computeMotionPlateLayout(
  item: MotionItem,
  canvas: { width: number; height: number }
): MotionLayoutMetrics {
  const width = Math.max(16, canvas.width || 1920);
  const height = Math.max(16, canvas.height || 1080);
  const unitScale = Math.min(width / 1080, height / 1080); // Consistent proportions across 16:9, 9:16, 1:1
  const safeMaxWidth = Math.round(width * 0.88);

  const portraitHero = height > width && item.text.length <= 14 &&
    (item.preset === "number-reveal-v1" || item.preset === "product-reveal-v1");
  let fontSizePx = Math.max(14, Math.round((portraitHero ? 94 : 36) * unitScale));
  let fontScaleWarning: string | undefined;

  const paddingXPx = Math.max(10, Math.round(24 * unitScale));
  const paddingYPx = Math.max(6, Math.round(14 * unitScale));
  const accentWidthPx =
    item.preset === "number-reveal-v1"
      ? Math.max(5, Math.round(12 * unitScale))
      : item.preset === "lower-third-v1"
        ? Math.max(4, Math.round(9 * unitScale))
        : Math.max(3, Math.round(7 * unitScale));

  const estimateWidth = (fs: number) =>
    Math.round(accentWidthPx + paddingXPx * 2 + item.text.length * fs * 0.62);

  if (estimateWidth(fontSizePx) > safeMaxWidth) {
    const minFontPx = Math.max(12, Math.round(fontSizePx * 0.62));
    while (fontSizePx > minFontPx && estimateWidth(fontSizePx) > safeMaxWidth) {
      fontSizePx -= 1;
    }
    fontScaleWarning = "Text scaled down slightly to remain cleanly inside the canvas safe width.";
  }

  const plateWidthPx = Math.min(safeMaxWidth, Math.max(Math.round(120 * unitScale), estimateWidth(fontSizePx)));
  const plateHeightPx = Math.max(24, Math.round(fontSizePx * 1.25 + paddingYPx * 2));
  const accentHeightPx = plateHeightPx;

  const safeMarginX = Math.round(width * 0.04);
  const safeMarginY = Math.round(height * 0.04);
  const rawLeft = Math.round(item.position.x * width - plateWidthPx / 2);
  const rawTop = Math.round(item.position.y * height - plateHeightPx / 2);

  const baseLeftPx = Math.max(safeMarginX, Math.min(width - safeMarginX - plateWidthPx, rawLeft));
  const baseTopPx = Math.max(safeMarginY, Math.min(height - safeMarginY - plateHeightPx, rawTop));

  return {
    plateWidthPx,
    plateHeightPx,
    fontSizePx,
    accentWidthPx,
    accentHeightPx,
    paddingXPx,
    paddingYPx,
    baseLeftPx,
    baseTopPx,
    ...(fontScaleWarning ? { fontScaleWarning } : {})
  };
}

/**
 * Checks whether a MotionItem's rendered plate vertically intersects the active
 * caption band centered at `captionPositionPct` (typically 74%–88% from canvas top).
 */
export function motionOverlapsCaptionBand(
  item: MotionItem,
  captionPositionPct = 82,
  canvas: { width: number; height: number } = { width: 1080, height: 1920 }
): boolean {
  const h = Math.max(16, canvas.height);
  const layout = computeMotionPlateLayout(item, canvas);
  const plateTop = layout.baseTopPx / h;
  const plateBottom = (layout.baseTopPx + layout.plateHeightPx) / h;
  const capCenter = Math.max(0.15, Math.min(0.95, captionPositionPct / 100));
  const capTop = Math.max(0.05, capCenter - 0.085);
  const capBottom = Math.min(0.96, capCenter + 0.085);
  return plateTop < capBottom && plateBottom > capTop;
}

/**
 * Returns a non-colliding normalized Y anchor (`position.y`) when a proposed motion item
 * would otherwise overlap active floating subtitles.
 */
export function resolveCollisionFreeMotionY(
  item: MotionItem,
  captionPositionPct = 82,
  canvas: { width: number; height: number } = { width: 1080, height: 1920 }
): number {
  if (!motionOverlapsCaptionBand(item, captionPositionPct, canvas)) {
    return item.position.y;
  }
  const candidateY = captionPositionPct >= 50 ? 0.18 : 0.82;
  return candidateY;
}

/**
 * Pure deterministic frame evaluation from absolute timelineTime.
 * Produces identical state whether played forward, paused, scrubbed, or frame-stepped.
 */
export function evaluateMotionItem(
  item: MotionItem,
  timelineTime: number,
  canvas: { width: number; height: number }
): EvaluatedMotionState {
  const metrics = computeMotionPlateLayout(item, canvas);
  const end = item.start + item.duration;
  if (!Number.isFinite(timelineTime) || timelineTime < item.start - 1e-6 || timelineTime >= end - 1e-6) {
    return {
      visible: false,
      progress: timelineTime >= end ? 1 : 0,
      enterProgress: 0,
      exitProgress: timelineTime >= end ? 1 : 0,
      opacity: 0,
      xPx: metrics.baseLeftPx,
      yPx: metrics.baseTopPx,
      translateXPx: 0,
      metrics
    };
  }

  const elapsed = Math.max(0, timelineTime - item.start);
  const remaining = Math.max(0, end - timelineTime);
  const enterSec = Math.max(0, item.animation.enterMs / 1000);
  const exitSec = Math.max(0, item.animation.exitMs / 1000);

  const unitScale = Math.min((canvas.width || 1920) / 1080, (canvas.height || 1080) / 1080);
  const maxSlidePx = 24 * Math.max(0.6, unitScale);

  const enterProgress = enterSec > 0 ? Math.min(1, elapsed / enterSec) : 1;
  const exitProgress = exitSec > 0 && remaining < exitSec ? Math.min(1, 1 - remaining / exitSec) : 0;

  let opacity = 1;
  let translateXPx = 0;

  if (enterProgress < 1) {
    const eased = easeOutCubic(enterProgress);
    opacity *= eased;
    translateXPx += (1 - eased) * maxSlidePx;
  }
  if (exitProgress > 0) {
    const easedOut = easeInCubic(exitProgress);
    opacity *= Math.max(0, 1 - easedOut);
    translateXPx -= easedOut * (maxSlidePx * 0.55);
  }

  const clampedOpacity = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
  const roundedDx = Math.round(translateXPx * 100) / 100;

  return {
    visible: clampedOpacity > 0.001,
    progress: Math.min(1, Math.max(0, elapsed / Math.max(0.001, item.duration))),
    enterProgress,
    exitProgress,
    opacity: clampedOpacity,
    xPx: Math.round((metrics.baseLeftPx + roundedDx) * 100) / 100,
    yPx: metrics.baseTopPx,
    translateXPx: roundedDx,
    metrics
  };
}

export function cloneMotionItems(items: MotionItem[] | undefined): MotionItem[] | undefined {
  if (!items) return undefined;
  return items.map((m) => ({
    ...m,
    position: { ...m.position },
    style: { ...m.style },
    animation: { ...m.animation }
  }));
}

export interface AddMotionItemInput {
  id?: string;
  kind?: MotionKind;
  preset?: MotionPreset;
  start: number;
  duration?: number;
  text: string;
  position?: Partial<MotionPosition>;
  style?: Partial<MotionStyle>;
  animation?: Partial<MotionAnimation>;
}

function getTimelineTotalDuration(timeline: Timeline): number {
  let maxEnd = 0;
  for (const t of timeline.tracks) {
    for (const c of t.clips) {
      const end = c.timelineStart + (c.sourceEnd - c.sourceStart);
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

export function addMotionItem(timeline: Timeline, input: AddMotionItemInput): Timeline {
  const existing = timeline.settings.motionItems ?? [];
  const itemId = input.id?.trim() || generateId();
  if (existing.some((m) => m.id === itemId)) {
    throw new Error(`Motion item id '${itemId}' already exists.`);
  }

  const candidate: MotionItem = {
    id: itemId,
    kind: input.kind ?? KEY_IDEA_V1_DEFAULTS.kind,
    preset: input.preset ?? KEY_IDEA_V1_DEFAULTS.preset,
    start: Math.round(input.start * 1000) / 1000,
    duration: Math.round((input.duration ?? KEY_IDEA_V1_DEFAULTS.duration) * 1000) / 1000,
    text: sanitizeMotionText(input.text),
    position: {
      x: input.position?.x ?? KEY_IDEA_V1_DEFAULTS.position.x,
      y: input.position?.y ?? KEY_IDEA_V1_DEFAULTS.position.y
    },
    style: {
      textColor: input.style?.textColor ?? KEY_IDEA_V1_DEFAULTS.style.textColor,
      accentColor: input.style?.accentColor ?? KEY_IDEA_V1_DEFAULTS.style.accentColor,
      backgroundColor: input.style?.backgroundColor ?? KEY_IDEA_V1_DEFAULTS.style.backgroundColor
    },
    animation: {
      enterMs: input.animation?.enterMs ?? KEY_IDEA_V1_DEFAULTS.animation.enterMs,
      exitMs: input.animation?.exitMs ?? KEY_IDEA_V1_DEFAULTS.animation.exitMs
    }
  };

  const seqDur = getTimelineTotalDuration(timeline);
  const errs = validateMotionItem(candidate, {
    sequenceDuration: seqDur > 0 ? seqDur : undefined,
    canvasWidth: timeline.settings.width ?? 1920,
    canvasHeight: timeline.settings.height ?? 1080
  });
  if (errs.length > 0) {
    throw new Error(errs.map((e) => e.message).join(" "));
  }

  const next: Timeline = {
    ...timeline,
    settings: {
      ...timeline.settings,
      motionItems: [...(cloneMotionItems(existing) ?? []), candidate]
    },
    updatedAt: new Date().toISOString()
  };

  const validation = validateTimeline(next);
  if (!validation.valid) {
    throw new Error(validation.errors.map((e) => e.message).join("; "));
  }
  return next;
}

export interface UpdateMotionItemPatch {
  preset?: MotionPreset;
  start?: number;
  duration?: number;
  text?: string;
  position?: Partial<MotionPosition>;
  style?: Partial<MotionStyle>;
  animation?: Partial<MotionAnimation>;
}

export function updateMotionItem(
  timeline: Timeline,
  motionId: string,
  patch: UpdateMotionItemPatch
): Timeline {
  const existing = timeline.settings.motionItems ?? [];
  const idx = existing.findIndex((m) => m.id === motionId);
  if (idx < 0) {
    throw new Error(`Motion item '${motionId}' not found on timeline.`);
  }
  const prev = existing[idx];
  const updated: MotionItem = {
    ...prev,
    ...(patch.preset !== undefined ? { preset: patch.preset } : {}),
    ...(patch.start !== undefined ? { start: Math.round(patch.start * 1000) / 1000 } : {}),
    ...(patch.duration !== undefined ? { duration: Math.round(patch.duration * 1000) / 1000 } : {}),
    ...(patch.text !== undefined ? { text: sanitizeMotionText(patch.text) } : {}),
    position: {
      x: patch.position?.x ?? prev.position.x,
      y: patch.position?.y ?? prev.position.y
    },
    style: {
      textColor: patch.style?.textColor ?? prev.style.textColor,
      accentColor: patch.style?.accentColor ?? prev.style.accentColor,
      backgroundColor: patch.style?.backgroundColor ?? prev.style.backgroundColor
    },
    animation: {
      enterMs: patch.animation?.enterMs ?? prev.animation.enterMs,
      exitMs: patch.animation?.exitMs ?? prev.animation.exitMs
    }
  };

  const seqDur = getTimelineTotalDuration(timeline);
  const errs = validateMotionItem(updated, {
    sequenceDuration: seqDur > 0 ? seqDur : undefined,
    canvasWidth: timeline.settings.width ?? 1920,
    canvasHeight: timeline.settings.height ?? 1080
  });
  if (errs.length > 0) {
    throw new Error(errs.map((e) => e.message).join(" "));
  }

  const nextList = cloneMotionItems(existing) ?? [];
  nextList[idx] = updated;

  const next: Timeline = {
    ...timeline,
    settings: {
      ...timeline.settings,
      motionItems: nextList
    },
    updatedAt: new Date().toISOString()
  };

  if (areTimelinesEquivalent(timeline, next)) {
    return timeline;
  }

  const validation = validateTimeline(next);
  if (!validation.valid) {
    throw new Error(validation.errors.map((e) => e.message).join("; "));
  }
  return next;
}

export function moveMotionItem(timeline: Timeline, motionId: string, newStart: number): Timeline {
  return updateMotionItem(timeline, motionId, { start: newStart });
}

export function trimMotionItem(
  timeline: Timeline,
  motionId: string,
  bounds: { start?: number; duration?: number }
): Timeline {
  return updateMotionItem(timeline, motionId, bounds);
}

export function removeMotionItem(timeline: Timeline, motionId: string): Timeline {
  const existing = timeline.settings.motionItems ?? [];
  const idx = existing.findIndex((m) => m.id === motionId);
  if (idx < 0) {
    throw new Error(`Motion item '${motionId}' not found on timeline.`);
  }
  const filtered = (cloneMotionItems(existing) ?? []).filter((m) => m.id !== motionId);
  const nextSettings = { ...timeline.settings };
  if (filtered.length > 0) {
    nextSettings.motionItems = filtered;
  } else {
    delete nextSettings.motionItems;
  }

  return {
    ...timeline,
    settings: nextSettings,
    updatedAt: new Date().toISOString()
  };
}
