import { validAudioMix } from "./audio-mix.js";
import { validClipEffects } from "./clip-effects.js";
import { validStyleRange, validStylePatch } from "./caption-style.js";
import { validCaptionEdit } from "./captions.js";
import { validateMotionItems } from "./motion.js";
import type { Timeline, Track, Clip, TrackType } from "./types.js";
import type { MediaAsset } from "../index.js";

export interface ValidationError {
  path: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

export class TimelineValidationError extends Error {
  public readonly errors: ValidationError[];

  constructor(message: string, errors: ValidationError[]) {
    super(message);
    this.name = "TimelineValidationError";
    this.errors = errors;
  }
}

const VALID_TRACK_TYPES: readonly TrackType[] = ["video", "audio", "caption"];

export function validateClip(
  clip: Clip,
  options?: {
    track?: Track;
    asset?: MediaAsset;
    pathPrefix?: string;
  }
): ValidationError[] {
  const errors: ValidationError[] = [];
  const prefix = options?.pathPrefix || `clip[${clip.id || "unknown"}]`;

  if (clip.effects !== undefined && (!validClipEffects(clip.effects) || (options?.track && options.track.type !== "video"))) {
    errors.push({path:prefix+".effects", message:"Invalid video clip effects."});
  }
  if (!clip.id || typeof clip.id !== "string" || clip.id.trim() === "") {
    errors.push({ path: `${prefix}.id`, message: "Clip ID must be a non-empty string." });
  }

  if (!clip.assetId || typeof clip.assetId !== "string" || clip.assetId.trim() === "") {
    errors.push({ path: `${prefix}.assetId`, message: "Clip assetId must be a non-empty string referencing a media asset." });
  }

  if (!clip.trackId || typeof clip.trackId !== "string" || clip.trackId.trim() === "") {
    errors.push({ path: `${prefix}.trackId`, message: "Clip trackId must be a non-empty string." });
  }

  // Timing validations
  if (typeof clip.sourceStart !== "number" || !Number.isFinite(clip.sourceStart)) {
    errors.push({ path: `${prefix}.sourceStart`, message: "sourceStart must be a finite number." });
  } else if (clip.sourceStart < 0) {
    errors.push({ path: `${prefix}.sourceStart`, message: `sourceStart cannot be negative (got ${clip.sourceStart}).` });
  }

  if (typeof clip.sourceEnd !== "number" || !Number.isFinite(clip.sourceEnd)) {
    errors.push({ path: `${prefix}.sourceEnd`, message: "sourceEnd must be a finite number." });
  }

  if (
    typeof clip.sourceStart === "number" &&
    Number.isFinite(clip.sourceStart) &&
    typeof clip.sourceEnd === "number" &&
    Number.isFinite(clip.sourceEnd)
  ) {
    if (clip.sourceEnd <= clip.sourceStart) {
      errors.push({
        path: `${prefix}.sourceEnd`,
        message: `sourceEnd (${clip.sourceEnd}) must be strictly greater than sourceStart (${clip.sourceStart}).`
      });
    }
  }

  if (typeof clip.timelineStart !== "number" || !Number.isFinite(clip.timelineStart)) {
    errors.push({ path: `${prefix}.timelineStart`, message: "timelineStart must be a finite number." });
  } else if (clip.timelineStart < 0) {
    errors.push({ path: `${prefix}.timelineStart`, message: `timelineStart cannot be negative (got ${clip.timelineStart}).` });
  }

  // Track reference consistency
  if (options?.track && clip.trackId !== options.track.id) {
    errors.push({
      path: `${prefix}.trackId`,
      message: `Clip trackId '${clip.trackId}' does not match containing track ID '${options.track.id}'.`
    });
  }

  // Track & Media Asset compatibility checks
  if (options?.track && options?.asset) {
    const { track, asset } = options;
    if (asset.role === "reference" || asset.excludeFromExport === true) {
      errors.push({
        path: `${prefix}.assetId`,
        message: `Reference asset '${asset.originalName}' is style-analysis only and cannot be placed on timeline or exported.`
      });
    } else if (asset.role === "soundtrack" && track.type !== "audio") {
      errors.push({
        path: `${prefix}.assetId`,
        message: `Soundtrack asset '${asset.originalName}' can only be placed on an audio or music bed track.`
      });
    }
    if (track.type === "video") {
      if (!asset.videoCodec || asset.width <= 0 || asset.height <= 0) {
        errors.push({
          path: `${prefix}.assetId`,
          message: `Asset '${asset.id}' has no valid video stream and cannot be placed on video track '${track.id}'.`
        });
      }
    } else if (track.type === "audio") {
      if (!asset.audioCodec) {
        errors.push({
          path: `${prefix}.assetId`,
          message: `Asset '${asset.id}' has no audio stream and cannot be placed on audio track '${track.id}'.`
        });
      }
    } else if (track.type === "caption") {
      // Caption tracks represent text/subtitle layers and cannot accept binary video or audio media assets
      const isCaptionAsset =
        asset.mimeType.includes("text") ||
        asset.mimeType.includes("subrip") ||
        asset.mimeType.includes("vtt") ||
        asset.format.toLowerCase().includes("srt") ||
        asset.format.toLowerCase().includes("vtt") ||
        asset.format.toLowerCase().includes("caption");

      if (!isCaptionAsset) {
        errors.push({
          path: `${prefix}.assetId`,
          message: `Asset '${asset.id}' (${asset.originalName}) is a ${asset.videoCodec ? "video" : "audio"} asset and cannot be placed on caption track '${track.id}'. Caption tracks accept only subtitle or text caption assets.`
        });
      }
    }
  }

  return errors;
}

export function validateTrack(
  track: Track,
  options?: {
    pathPrefix?: string;
    assetsMap?: Map<string, MediaAsset>;
  }
): ValidationError[] {
  const errors: ValidationError[] = [];
  const prefix = options?.pathPrefix || `track[${track.id || "unknown"}]`;

  if (!track.id || typeof track.id !== "string" || track.id.trim() === "") {
    errors.push({ path: `${prefix}.id`, message: "Track ID must be a non-empty string." });
  }

  if (!track.name || typeof track.name !== "string" || track.name.trim() === "") {
    errors.push({ path: `${prefix}.name`, message: "Track name must be a non-empty string." });
  }

  if (track.role !== undefined && !(track.role === "broll" && track.type === "video" || track.role === "music" && track.type === "audio")) {
    errors.push({path: `${prefix}.role`, message: "Music requires an audio track and B-roll requires a video track."});
  }
  if (!VALID_TRACK_TYPES.includes(track.type)) {
    errors.push({
      path: `${prefix}.type`,
      message: `Invalid track type '${track.type}'. Must be one of: ${VALID_TRACK_TYPES.join(", ")}.`
    });
  }

  if (typeof track.index !== "number" || !Number.isInteger(track.index) || track.index < 0) {
    errors.push({ path: `${prefix}.index`, message: "Track index must be a non-negative integer." });
  }

  if (typeof track.enabled !== "boolean") {
    errors.push({ path: `${prefix}.enabled`, message: "Track enabled property must be a boolean." });
  }

  if (!Array.isArray(track.clips)) {
    errors.push({ path: `${prefix}.clips`, message: "Track clips must be an array." });
  } else {
    track.clips.forEach((clip, cIdx) => {
      const asset = options?.assetsMap?.get(clip.assetId);
      const clipErrors = validateClip(clip, {
        track,
        asset,
        pathPrefix: `${prefix}.clips[${cIdx}]`
      });
      errors.push(...clipErrors);
    });
  }

  return errors;
}

export interface ValidateTimelineOptions {
  assets?: MediaAsset[] | Map<string, MediaAsset>;
}

export function validateTimeline(
  timeline: Timeline,
  options?: ValidateTimelineOptions
): ValidationResult {
  const errors: ValidationError[] = [];

  // 1. Timeline and Project ID checks
  if (!timeline.id || typeof timeline.id !== "string" || timeline.id.trim() === "") {
    errors.push({ path: "timeline.id", message: "Timeline ID must be a non-empty string." });
  }

  if (!timeline.projectId || typeof timeline.projectId !== "string" || timeline.projectId.trim() === "") {
    errors.push({ path: "timeline.projectId", message: "Project ID must be a non-empty string." });
  }

  // 1b. Revision check (when present, must be positive integer >= 1)
  if (timeline.revision !== undefined) {
    if (typeof timeline.revision !== "number" || !Number.isInteger(timeline.revision) || timeline.revision < 1) {
      errors.push({
        path: "timeline.revision",
        message: `Timeline revision must be a positive integer >= 1 (got ${timeline.revision}).`
      });
    }
  }

  // 2. Settings check
  if (!timeline.settings || typeof timeline.settings !== "object") {
    errors.push({ path: "timeline.settings", message: "Timeline settings must be defined." });
  } else {
    if (
      typeof timeline.settings.frameRate !== "number" ||
      !Number.isFinite(timeline.settings.frameRate) ||
      timeline.settings.frameRate <= 0
    ) {
      errors.push({
        path: "timeline.settings.frameRate",
        message: "Timeline frameRate must be a positive finite number."
      });
    }
  }

  if (timeline.settings?.audioMix !== undefined && !validAudioMix(timeline.settings.audioMix)) {
    errors.push({path:"timeline.settings.audioMix",message:"Invalid audio mix."});
  }
  if (timeline.settings?.captionStyle !== undefined && !validStylePatch(timeline.settings.captionStyle))
    errors.push({path:"timeline.settings.captionStyle", message:"Invalid caption style."});
  const ranges=timeline.settings?.captionStyleRanges;
  if (ranges !== undefined && (!Array.isArray(ranges) || !ranges.every(validStyleRange))) errors.push({path:'timeline.settings.captionStyleRanges',message:'Invalid caption style range.'});
  const edits = timeline.settings?.captionEdits;
  if (edits !== undefined && (!Array.isArray(edits) || !edits.every(validCaptionEdit))) {
    errors.push({path:"timeline.settings.captionEdits", message:"Invalid caption edits."});
  }
  if (timeline.settings?.motionItems !== undefined) {
    let seqDur = 0;
    if (Array.isArray(timeline.tracks)) {
      for (const track of timeline.tracks) {
        if (!Array.isArray(track.clips)) continue;
        for (const clip of track.clips) {
          if (typeof clip.timelineStart === "number" && typeof clip.sourceStart === "number" && typeof clip.sourceEnd === "number") {
            const end = clip.timelineStart + Math.max(0, clip.sourceEnd - clip.sourceStart);
            if (Number.isFinite(end) && end > seqDur) seqDur = end;
          }
        }
      }
    }
    errors.push(...validateMotionItems(timeline.settings.motionItems, {
      sequenceDuration: seqDur > 0 ? seqDur : undefined,
      canvasWidth: timeline.settings.width ?? 1920,
      canvasHeight: timeline.settings.height ?? 1080
    }));
  }
  if (timeline.settings?.protectedRanges !== undefined) {
    if (!Array.isArray(timeline.settings.protectedRanges)) {
      errors.push({ path: "timeline.settings.protectedRanges", message: "protectedRanges must be an array." });
    } else {
      timeline.settings.protectedRanges.forEach((pr, idx) => {
        if (
          !pr ||
          typeof pr.id !== "string" ||
          !pr.id.trim() ||
          typeof pr.timelineStart !== "number" ||
          !Number.isFinite(pr.timelineStart) ||
          pr.timelineStart < 0 ||
          typeof pr.timelineEnd !== "number" ||
          !Number.isFinite(pr.timelineEnd) ||
          pr.timelineEnd <= pr.timelineStart
        ) {
          errors.push({
            path: `timeline.settings.protectedRanges[${idx}]`,
            message: "Invalid protected range timing or identifier."
          });
        }
      });
    }
  }

  // Build assets lookup map if provided
  let assetsMap: Map<string, MediaAsset> | undefined;
  if (options?.assets) {
    if (options.assets instanceof Map) {
      assetsMap = options.assets;
    } else if (Array.isArray(options.assets)) {
      assetsMap = new Map(options.assets.map((a) => [a.id, a]));
    }
  }

  // 3. Track checks & uniqueness
  if (!Array.isArray(timeline.tracks)) {
    errors.push({ path: "timeline.tracks", message: "Timeline tracks must be an array." });
    return { valid: false, errors };
  }

  const seenTrackIds = new Set<string>();
  const seenTrackIndices = new Set<number>();
  const seenClipIds = new Set<string>();

  timeline.tracks.forEach((track, tIdx) => {
    if (track.id) {
      if (seenTrackIds.has(track.id)) {
        errors.push({
          path: `timeline.tracks[${tIdx}].id`,
          message: `Duplicate track ID '${track.id}' found.`
        });
      } else {
        seenTrackIds.add(track.id);
      }
    }

    if (typeof track.index === "number") {
      if (seenTrackIndices.has(track.index)) {
        errors.push({
          path: `timeline.tracks[${tIdx}].index`,
          message: `Duplicate track index '${track.index}' found.`
        });
      } else {
        seenTrackIndices.add(track.index);
      }
    }

    const trackErrors = validateTrack(track, {
      pathPrefix: `timeline.tracks[${tIdx}]`,
      assetsMap
    });
    errors.push(...trackErrors);

    // Check clip uniqueness across entire timeline
    if (Array.isArray(track.clips)) {
      track.clips.forEach((clip, cIdx) => {
        if (clip.id) {
          if (seenClipIds.has(clip.id)) {
            errors.push({
              path: `timeline.tracks[${tIdx}].clips[${cIdx}].id`,
              message: `Duplicate clip ID '${clip.id}' found on timeline.`
            });
          } else {
            seenClipIds.add(clip.id);
          }
        }

        // If asset catalog was provided, verify clip references an existing media asset
        if (assetsMap && clip.assetId && !assetsMap.has(clip.assetId)) {
          errors.push({
            path: `timeline.tracks[${tIdx}].clips[${cIdx}].assetId`,
            message: `Clip '${clip.id}' references nonexistent media asset '${clip.assetId}'.`
          });
        }
      });
    }
  });

  return {
    valid: errors.length === 0,
    errors
  };
}

