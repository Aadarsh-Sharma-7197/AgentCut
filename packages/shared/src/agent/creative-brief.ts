import type { MediaAssetRole } from "../index.js";
import type { CaptionStyle } from "../timeline/caption-style.js";
import type { CutTransition, Timeline } from "../timeline/types.js";
import type { AgentEditingPlan, PlanEvidenceReference, ProposedOperation } from "./types.js";

export type BriefMood = "phonk" | "energetic" | "calm" | "balanced";
export type BriefPacing = "rapid" | "brisk" | "measured" | "deliberate";
export type HookPreference = "payoff-first" | "problem-first" | "auto";
export type MusicPolicy = "supplied_track" | "none" | "optional";
export type CutawayPolicy = "owned_relevant" | "minimal" | "none";
export type DurationTargetMode = "approximate" | "maximum" | "exact";
export type BriefFieldSource = "explicit" | "inferred" | "reference";

export interface ProtectedRange {
  id: string;
  timelineStart: number;
  timelineEnd: number;
  reason?: string;
  lockVideo?: boolean;
  lockAudio?: boolean;
  lockCaptions?: boolean;
  lockEffects?: boolean;
}

export interface CreativeBriefCaptionTreatment {
  enabled: boolean;
  look?: CaptionStyle["look"];
  entrance?: CaptionStyle["entrance"];
  font?: CaptionStyle["font"];
  color?: string;
  accent?: string;
  position?: number;
  wordHighlightRequested?: boolean;
  alignedWordsAvailable?: boolean;
  fallbackNote?: string;
}

export interface CreativeBrief {
  version: 1;
  objective: string;
  audience?: string;
  outputFormat: "9:16" | "16:9" | "1:1";
  targetDurationSeconds?: number;
  durationMode?: DurationTargetMode;
  language?: string;
  mood: BriefMood;
  pacing: BriefPacing;
  hookPreference: HookPreference;
  captionTreatment: CreativeBriefCaptionTreatment;
  musicPolicy: MusicPolicy;
  cutawayPolicy: CutawayPolicy;
  audioCleanupRequested?: boolean;
  noiseReduction?: boolean;
  normalizeLoudness?: boolean;
  preferredTransition?: CutTransition;
  protectedRanges: ProtectedRange[];
  exclusions: string[];
  referenceAssetIds: string[];
  sourceRoles: Record<string, MediaAssetRole>;
  fieldProvenance: Record<string, BriefFieldSource>;
  conflictQuestion?: string;
}

export interface StoryBeat {
  id: string;
  purpose: "hook" | "context" | "detail" | "payoff";
  assetId: string;
  sourceStart: number;
  sourceEnd: number;
  visual: string;
  audioContinuity: "speech" | "ambient" | "music_under";
  overlayAssetId?: string;
  overlayReason?: string;
  evidence: PlanEvidenceReference[];
  reason: string;
  locked?: boolean;
}

export interface CutawayCandidateScore {
  assetId: string;
  assetName: string;
  sourceStart: number;
  sourceEnd: number;
  score: number;
  reason: string;
  visuallyConfirmed: boolean;
  recommendedZoom?: number;
}

export interface CutawayPlacementDecision {
  beatId: string;
  timelineStart: number;
  duration: number;
  selected?: CutawayCandidateScore;
  alternatives: CutawayCandidateScore[];
  locked?: boolean;
  missingShotSuggestion?: string;
}

export interface CreativeDraftVariant {
  id: "A" | "B";
  label: string;
  hookStyle: "payoff-first" | "problem-first" | "single";
  reason: string;
  changedRanges: Array<{ start: number; end: number; summary: string }>;
  skippedItems: Array<{ item: string; reason: string; nextAction?: string }>;
  beats: StoryBeat[];
  cutawayPlacements: CutawayPlacementDecision[];
  missingShotSuggestions: string[];
  operations: ProposedOperation[];
  timelinePreview: Timeline;
  editingPlan: AgentEditingPlan;
  planHash: string;
  limitations: string[];
  generatedBy: "gemini" | "local-fallback";
}

export interface FirstCutPreferences {
  analyzeSpeech: boolean;
  detectScenes: boolean;
  suggestBroll: boolean;
  createMotionGraphics: boolean;
  autoStock?: boolean;
  semanticReview?: boolean;
  syncBeatsWithMusic: boolean; // Explicit opt-in only (default false)
}

export const DEFAULT_FIRST_CUT_PREFERENCES: FirstCutPreferences = {
  analyzeSpeech: true,
  detectScenes: true,
  suggestBroll: true,
  createMotionGraphics: true,
  syncBeatsWithMusic: false
};

export interface CreativeDraft {
  id: string;
  projectId: string;
  firstCutJobId?: string;
  baseRevision: number;
  brief: CreativeBrief;
  activeVariant: "A" | "B";
  variants: CreativeDraftVariant[];
  singleVariantReason?: string;
  lockedRanges: ProtectedRange[];
  sourceAssetVersions: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}
