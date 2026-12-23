export type TrackType = "video" | "audio" | "caption";

export interface CaptionEdit {
  speaker?:string;
  assetId: string;
  segmentId: number;
  style?: Partial<import('./caption-style.js').CaptionStyle>;
  text?: string;
  start?: number;
  end?: number;
}

export interface TimelineSettings {
  audioMix?: import("./audio-mix.js").AudioMix;
  captionStyleRanges?: import('./caption-style.js').CaptionStyleRange[];
  captionStyle?: Partial<import('./caption-style.js').CaptionStyle>;
  captionEdits?: CaptionEdit[];
  monochrome?: boolean;
  dipToBlack?: boolean;
  slowPushIn?: boolean;
  floatingCaptions?: boolean;
  frameRate: number; // Frames per second (e.g. 24, 25, 30, 60)
  width?: number;    // Canvas width in pixels (e.g. 1920)
  height?: number;   // Canvas height in pixels (e.g. 1080)
  cropXOffset?: number; // Horizontal framing pan (-1 to 1) for portrait sequences
  motionItems?: import("./motion.js").MotionItem[];
  protectedRanges?: import("../agent/creative-brief.js").ProtectedRange[];
}

export type CutTransition = "cut" | "dissolve" | "wipe" | "slide" | "dipBlack" | "dipWhite";

export interface ClipEffects {
  vignette?: number;
  zoom?: number; // Negative values pull out, positive values push in.
  warmth?: number;
  contrast?: number;
  transition?: CutTransition;
  transitionSeconds?: number;
  monochrome: number; // Strength from 0 to 1
  fadeIn: number;     // Seconds from black
  fadeOut: number;    // Seconds to black
}

export interface Clip {
  effects?: ClipEffects;
  id: string;             // Stable unique clip ID
  assetId: string;        // Reference to imported media asset ID
  trackId: string;        // ID of the track containing this clip
  sourceStart: number;    // In-point within source media in seconds (inclusive)
  sourceEnd: number;      // Out-point within source media in seconds (exclusive)
  timelineStart: number;  // Placement position on the timeline in seconds
  name?: string;          // Optional user-friendly clip label
}

export interface Track {
  role?: "broll" | "music";
  id: string;             // Stable unique track ID
  name: string;           // Track label (e.g. "Video 1", "Audio 1", "Captions")
  type: TrackType;        // "video" | "audio" | "caption"
  index: number;          // Ordering index (0-based)
  enabled: boolean;       // Mute/solo/visibility flag
  clips: Clip[];          // Clips placed on this track
}

export interface Timeline {
  id: string;             // Stable unique timeline ID
  projectId: string;      // ID of associated project
  tracks: Track[];        // Collection of tracks
  settings: TimelineSettings; // Frame rate and resolution settings
  revision?: number;      // Monotonically increasing revision counter (defaults to 1 if unset)
  createdAt: string;      // ISO timestamp
  updatedAt: string;      // ISO timestamp
}

/**
 * Returns the timeline revision, defaulting to 1 if undefined or invalid.
 */
export function getTimelineRevision(timeline: Pick<Timeline, "revision">): number {
  return typeof timeline.revision === "number" && Number.isInteger(timeline.revision) && timeline.revision >= 1
    ? timeline.revision
    : 1;
}

/**
 * Calculates the derived duration of a clip: sourceEnd - sourceStart.
 * Per timeline principles, duration is derived and never stored separately.
 */
export function getClipDuration(clip: Pick<Clip, "sourceStart" | "sourceEnd">): number {
  return clip.sourceEnd - clip.sourceStart;
}

/**
 * Calculates the derived end timestamp of a clip on the timeline.
 */
export function getClipTimelineEnd(
  clip: Pick<Clip, "timelineStart" | "sourceStart" | "sourceEnd">
): number {
  return clip.timelineStart + getClipDuration(clip);
}

/**
 * Calculates the total derived duration of a timeline based on the furthest clip end time.
 */
export function getTimelineDuration(timeline: Timeline): number {
  let maxEnd = 0;
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const end = getClipTimelineEnd(clip);
      if (end > maxEnd) {
        maxEnd = end;
      }
    }
  }
  return maxEnd;
}

