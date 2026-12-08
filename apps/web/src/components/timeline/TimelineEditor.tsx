import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { Timeline, MediaAsset, Clip, Track, TrackType } from "@agentcut/shared";
import {
  getTimelineDuration,
  moveClip,
  splitClipWithResult,
  trimClip,
  deleteClip,
  addTrack,
  addClip,
  addBrollOverlay,
  findActiveVideoClipAtTime,
  createEmptyTimeline,
  renameTrack,
  reorderTrack,
  deleteTrack,
  generateDefaultTrackName,
  TimelineHistory
} from "@agentcut/shared";
import { fetchProjectTimeline, saveProjectTimeline } from "../../api/timeline";
import { TimelineSaveQueue } from "../../utils/timelineSaveQueue";
import {
  calculatePixelsPerSecond,
  calculateTimelineWidth,
  calculateDraggedTimelineStart,
  calculateTrimmedClip,
  isTrackTypeCompatible,
  formatTimeCode,
  formatClipDuration,
  DEFAULT_ZOOM
} from "../../utils/timelineCalculations";
import { EffectLibrary } from "./EffectLibrary";
import { TimelineVersions } from "./TimelineVersions";
import { TimelinePreview } from "./TimelinePreview";
import { TimelineToolbar, type SaveStatus } from "./TimelineToolbar";
import { TimelineRuler } from "./TimelineRuler";
import { TimelineTrack } from "./TimelineTrack";
import { TimelinePlayhead } from "./TimelinePlayhead";
import { TimelineExportModal } from "./TimelineExportModal";
import { AgentAssistantPanel } from "../agent/AgentAssistantPanel";
import type { ApproveAgentRequestResponse } from "../../api/agent";
import "./timeline.css";
import { SourceAnalysis } from "../SourceAnalysis";
import type { SourceRange } from "../SourceMoments";

interface TimelineEditorProps {
  projectId: string;
  mediaAssets: MediaAsset[];
  selectedAssetId?: string;
  onSelectAsset: (asset: MediaAsset) => void;
  onImport: () => void;
  isUploading: boolean;
  isLoadingMedia: boolean;
}

interface DragState {
  clip: Clip;
  sourceTrack: Track;
  startClientX: number;
  startClientY: number;
  startScrollLeft: number;
  hasMoved: boolean;
  currentTimelineStart: number;
  targetTrackId: string;
  targetTrackType: string;
  isCompatible: boolean;
}

interface TrimState {
  clip: Clip;
  edge: "left" | "right";
  startClientX: number;
  startScrollLeft: number;
  previewClip: Clip;
  mediaDuration?: number;
}

export const TimelineEditor: React.FC<TimelineEditorProps> = ({
  projectId,
  mediaAssets,
  selectedAssetId, onSelectAsset, onImport, isUploading, isLoadingMedia
}) => {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(DEFAULT_ZOOM);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => !prev);
  }, []);

  // Selection state (frontend-only, non-persisted)
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  // Drag-and-drop state (horizontal movement)
  const [dragState, setDragState] = useState<DragState | null>(null);

  // Trimming state (edge resize)
  const [trimState, setTrimState] = useState<TrimState | null>(null);

  // Persistence & feedback states
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  // Persistence queue & scroll refs
  const saveQueueRef = useRef<TimelineSaveQueue | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const [visiblePixels,setVisiblePixels] = useState<[number,number]>([0,2500]);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const sync = () => {
      const left = Math.max(0,Math.floor(el.scrollLeft/512)*512-512);
      const right = left+el.clientWidth+1536;
      setVisiblePixels(old => old[0]===left && old[1]===right ? old : [left,right]);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    el.addEventListener("scroll",sync,{passive:true});
    return () => {observer.disconnect();el.removeEventListener("scroll",sync);};
  },[!!timeline]);
  // Undo/Redo history
  const historyRef = useRef<TimelineHistory>(new TimelineHistory({ maxHistory: 50 }));
  const [canUndo, setCanUndo] = useState<boolean>(false);
  const [canRedo, setCanRedo] = useState<boolean>(false);

  // Export MP4 modal state
  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);

  // Agent Assistant dock state
  const [sidePanel, setSidePanel] = useState<"agent" | "inspector" | "effects" | "source">("agent");
  const [binView, setBinView] = useState<"media" | "index">("media");
  const [sourceQuery, setSourceQuery] = useState("");
  const [isAgentOpen, setIsAgentOpen] = useState<boolean>(true);
  const [isAgentExecuting, setIsAgentExecuting] = useState<boolean>(false);
  const lastSynchronizedExecutionId = useRef<string | null>(null);

  const updateHistoryFlags = useCallback(() => {
    if (historyRef.current) {
      setCanUndo(historyRef.current.canUndo());
      setCanRedo(historyRef.current.canRedo());
    }
  }, []);

  const hasAutoInitialized = useRef(false);

  const handleInitializeTimeline = useCallback(
    async (assetsToUse: MediaAsset[]) => {
      if (!assetsToUse || assetsToUse.length === 0) return;
      setIsLoading(true);
      setError(null);
      hasAutoInitialized.current = true;
      try {
        const primaryAsset = assetsToUse[0];
        const duration = primaryAsset.duration || 10;
        const baseTl = createEmptyTimeline({
          projectId,
          settings: {
            frameRate: 30,
            width: primaryAsset.width || 1920,
            height: primaryAsset.height || 1080
          }
        });
        const withTrack = addTrack(baseTl, { name: "Video 1", type: "video" });
        const initialTimeline = addClip(withTrack, {
          trackId: withTrack.tracks[0].id,
          assetId: primaryAsset.id,
          sourceStart: 0,
          sourceEnd: duration,
          timelineStart: 0,
          name: primaryAsset.originalName || "Video Clip"
        });

        const saved = await saveProjectTimeline(projectId, initialTimeline);
        setTimeline(saved);
        historyRef.current.init(saved);
        updateHistoryFlags();
        saveQueueRef.current?.setLastSavedTimeline(saved);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to initialize timeline.";
        setError(msg);
      } finally {
        setIsLoading(false);
      }
    },
    [projectId, updateHistoryFlags]
  );

  const loadTimeline = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      if (saveQueueRef.current && saveQueueRef.current.isBusy()) {
        await saveQueueRef.current.waitForIdle();
      }
      const data = await fetchProjectTimeline(projectId);
      setTimeline(data);
      if (data) {
        hasAutoInitialized.current = true;
        historyRef.current.init(data);
        updateHistoryFlags();
        saveQueueRef.current?.setLastSavedTimeline(data);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load project timeline.";
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [projectId, updateHistoryFlags]);

  useEffect(() => {
    loadTimeline();
  }, [loadTimeline]);

  useEffect(() => {
    if (!timeline && !error && !isLoading && mediaAssets.length > 0 && !hasAutoInitialized.current) {
      handleInitializeTimeline(mediaAssets);
    }
  }, [timeline, error, isLoading, mediaAssets, handleInitializeTimeline]);

  /**
   * Prepares the editor before an agent approval request is sent to the backend.
   * Locks timeline editing and drains any pending local saves.
   */
  const handleBeforeApprove = useCallback(async () => {
    setIsAgentExecuting(true);
    if (saveQueueRef.current && saveQueueRef.current.isBusy()) {
      await saveQueueRef.current.waitForIdle();
    }
  }, []);

  /**
   * Applies an approved agent plan execution authoritatively to the live timeline,
   * save queue, and history stack as exactly one undoable external step.
   */
  const handleApplyAgentExecution = useCallback(
    async (res: ApproveAgentRequestResponse) => {
      try {
        const { timeline: committedTimeline, receipt } = res;
        if (!committedTimeline || !receipt) return;

        // 1. Prevent duplicate timeline application
        if (lastSynchronizedExecutionId.current === receipt.executionId) {
          return;
        }

        // 2. Prevent older pending local save-queue operations from overwriting the agent-executed timeline
        if (saveQueueRef.current && saveQueueRef.current.isBusy()) {
          await saveQueueRef.current.waitForIdle();
        }

        // 3. Synchronize saveQueue with confirmed authoritative timeline
        saveQueueRef.current?.setLastSavedTimeline(committedTimeline);

        // 4. Synchronize undo/redo history as ONE external undoable step
        if (historyRef.current) {
          historyRef.current.push(committedTimeline);
          updateHistoryFlags();
        }

        // 5. Update live timeline state
        setTimeline(committedTimeline);
        lastSynchronizedExecutionId.current = receipt.executionId;
      } finally {
        setIsAgentExecuting(false);
      }
    },
    [updateHistoryFlags]
  );

  // Map assetId to original filename for display on clips
  const assetNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const asset of mediaAssets) {
      map[asset.id] = asset.originalName;
    }
    return map;
  }, [mediaAssets]);

  // Pixels per second & dimensions
  const pps = useMemo(() => calculatePixelsPerSecond(zoom), [zoom]);
  const timelineDuration = useMemo(() => {
    if (!timeline) return 0;
    return getTimelineDuration(timeline);
  }, [timeline]);

  const timelineWidth = useMemo(() => {
    return calculateTimelineWidth(timelineDuration, pps);
  }, [timelineDuration, pps]);

  // Lookup details for the currently selected clip (live during trimming)
  const selectedClipInfo = useMemo(() => {
    if (!selectedClipId || !timeline) return null;
    for (const track of timeline.tracks) {
      const clip = track.clips.find((c) => c.id === selectedClipId);
      if (clip) {
        const effectiveClip =
          trimState && trimState.clip.id === clip.id ? trimState.previewClip : clip;
        return { clip: effectiveClip, track };
      }
    }
    return null;
  }, [selectedClipId, timeline, trimState]);

  const handleSeek = useCallback(
    (seconds: number) => {
      const maxBound = Math.max(30, timelineDuration + 10);
      const clampedTime = Math.max(0, Math.min(seconds, maxBound));
      setCurrentTime(clampedTime);
    },
    [timelineDuration]
  );

  const lastSoughtAsset = useRef<string>();
  // When selectedAssetId is passed from Media Library, seek playhead to its clip on timeline
  useEffect(() => {
    if (!selectedAssetId || !timeline || lastSoughtAsset.current === selectedAssetId) return;
    lastSoughtAsset.current = selectedAssetId;
    for (const track of timeline.tracks) {
      const match = track.clips.find((c) => c.assetId === selectedAssetId);
      if (match) {
        handleSeek(match.timelineStart);
        setSelectedClipId(match.id);
        break;
      }
    }
  }, [selectedAssetId, timeline, handleSeek]);

  const handleResetZoom = () => {
    setZoom(DEFAULT_ZOOM);
  };

  // Selection handlers
  const handleSelectClip = (clipId: string) => {
    setSelectedClipId(clipId);
  };

  const handleDeselect = () => {
    setSelectedClipId(null);
  };

  // Initialize persistence queue
  useEffect(() => {
    saveQueueRef.current = new TimelineSaveQueue({
      saveFn: (payload) => saveProjectTimeline(projectId, payload),
      onSaveStart: () => {
        setSaveStatus("saving");
        setSaveError(null);
      },
      onSaveSuccess: (saved) => {
        setTimeline(saved);
        setSaveStatus("saved");
        setTimeout(() => {
          setSaveStatus((prev) => (prev === "saved" ? "idle" : prev));
        }, 2500);
      },
      onSaveError: (err, rolledBackTimeline) => {
        if (rolledBackTimeline) {
          setTimeline(rolledBackTimeline);
          historyRef.current.reconcile(rolledBackTimeline);
          updateHistoryFlags();
        }
        setSaveStatus("error");
        setSaveError(err.message || "Failed to save timeline.");
      },
      initialTimeline: timeline
    });
  }, [projectId]);

  // Keep queue baseline in sync with loaded timeline
  useEffect(() => {
    if (timeline && saveQueueRef.current && !saveQueueRef.current.isBusy()) {
      saveQueueRef.current.setLastSavedTimeline(timeline);
    }
  }, [timeline]);

  // Persists updated timeline with optimistic UI update and serialized queue dispatch
  const persistTimeline = useCallback(
    (nextTimeline: Timeline) => {
      if (isAgentExecuting) {
        console.warn("[TimelineEditor] Edit prevented: Agent execution is active.");
        return;
      }
      // 1. Optimistic UI update
      setTimeline(nextTimeline);

      // 2. Enqueue into serialized queue
      saveQueueRef.current?.enqueue(nextTimeline);
    },
    [isAgentExecuting]
  );

  const handleUndo = useCallback(() => {
    if (isAgentExecuting) return;
    setIsPlaying(false);
    if (!historyRef.current.canUndo()) return;
    const prev = historyRef.current.undo();
    if (prev) {
      updateHistoryFlags();
      persistTimeline(prev);
      setSelectedClipId((currentSelected) => {
        if (!currentSelected) return null;
        const exists = prev.tracks.some((t) => t.clips.some((c) => c.id === currentSelected));
        return exists ? currentSelected : null;
      });
      setNoticeMessage(null);
    }
  }, [isAgentExecuting, persistTimeline, updateHistoryFlags]);

  const handleRedo = useCallback(() => {
    if (isAgentExecuting) return;
    setIsPlaying(false);
    if (!historyRef.current.canRedo()) return;
    const next = historyRef.current.redo();
    if (next) {
      updateHistoryFlags();
      persistTimeline(next);
      setSelectedClipId((currentSelected) => {
        if (!currentSelected) return null;
        const exists = next.tracks.some((t) => t.clips.some((c) => c.id === currentSelected));
        return exists ? currentSelected : null;
      });
      setNoticeMessage(null);
    }
  }, [isAgentExecuting, persistTimeline, updateHistoryFlags]);

  // Split operation condition: clip selected AND currentTime strictly inside clip interval
  const canSplit = useMemo(() => {
    if (!selectedClipInfo) return false;
    const clip = selectedClipInfo.clip;
    const clipDuration = clip.sourceEnd - clip.sourceStart;
    const clipTimelineEnd = clip.timelineStart + clipDuration;
    return currentTime > clip.timelineStart && currentTime < clipTimelineEnd;
  }, [selectedClipInfo, currentTime]);

  const handleSplitClip = useCallback(() => {
    if (isAgentExecuting || !timeline || !selectedClipId || !canSplit) return;
    setIsPlaying(false);
    try {
      const result = splitClipWithResult(timeline, selectedClipId, currentTime, {
        assets: mediaAssets
      });

      // 1. Push to history & update undo/redo flags
      historyRef.current.push(result.timeline);
      updateHistoryFlags();

      // 2. Optimistic UI update & serialized persistence
      persistTimeline(result.timeline);

      // 3. Select the second clip segment as preferred by requirements
      setSelectedClipId(result.secondClip.id);
      setNoticeMessage(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to split clip.";
      setNoticeMessage(msg);
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }, [
    isAgentExecuting,
    timeline,
    selectedClipId,
    canSplit,
    currentTime,
    mediaAssets,
    persistTimeline,
    updateHistoryFlags
  ]);

  const handleDeleteSelectedClip = useCallback(() => {
    if (isAgentExecuting || !timeline || !selectedClipId) return;
    setIsPlaying(false);
    try {
      const updated = deleteClip(timeline, selectedClipId, { assets: mediaAssets });
      // 1. Push to history & update undo/redo flags
      historyRef.current.push(updated);
      updateHistoryFlags();

      // 2. Optimistic UI update & serialized queue persistence
      persistTimeline(updated);
      setSelectedClipId(null);
      setNoticeMessage(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to delete clip.";
      setNoticeMessage(msg);
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }, [
    isAgentExecuting,
    timeline,
    selectedClipId,
    mediaAssets,
    persistTimeline,
    updateHistoryFlags
  ]);

  // Track Management Handlers
  const handleAddTrack = useCallback(
    (type: TrackType) => {
      if (isAgentExecuting || !timeline) return;
      setIsPlaying(false);
      try {
        const defaultName = generateDefaultTrackName(timeline, type);
        const updated = addTrack(
          timeline,
          { name: defaultName, type },
          { assets: mediaAssets }
        );

        historyRef.current.push(updated);
        updateHistoryFlags();
        persistTimeline(updated);
        setNoticeMessage(null);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to add track.";
        setNoticeMessage(msg);
        setTimeout(() => setNoticeMessage(null), 3500);
      }
    },
    [isAgentExecuting, timeline, mediaAssets, persistTimeline, updateHistoryFlags]
  );

  const handleRenameTrack = useCallback(
    (trackId: string, newName: string) => {
      if (isAgentExecuting || !timeline) return;
      setIsPlaying(false);
      try {
        const updated = renameTrack(
          timeline,
          trackId,
          newName,
          { assets: mediaAssets }
        );

        historyRef.current.push(updated);
        updateHistoryFlags();
        persistTimeline(updated);
        setNoticeMessage(null);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to rename track.";
        setNoticeMessage(msg);
        setTimeout(() => setNoticeMessage(null), 3500);
      }
    },
    [isAgentExecuting, timeline, mediaAssets, persistTimeline, updateHistoryFlags]
  );

  const handleMoveTrack = useCallback(
    (trackId: string, direction: "up" | "down") => {
      if (isAgentExecuting || !timeline) return;
      setIsPlaying(false);
      try {
        const updated = reorderTrack(
          timeline,
          trackId,
          direction,
          { assets: mediaAssets }
        );

        historyRef.current.push(updated);
        updateHistoryFlags();
        persistTimeline(updated);
        setNoticeMessage(null);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to move track.";
        setNoticeMessage(msg);
        setTimeout(() => setNoticeMessage(null), 3500);
      }
    },
    [isAgentExecuting, timeline, mediaAssets, persistTimeline, updateHistoryFlags]
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      if (isAgentExecuting || !timeline) return;
      setIsPlaying(false);

      const targetTrack = timeline.tracks.find((t) => t.id === trackId);
      if (targetTrack && targetTrack.clips.length > 0) {
        setNoticeMessage(
          `Cannot delete track "${targetTrack.name}": it contains ${targetTrack.clips.length} clip(s). Remove or move the clips first.`
        );
        setTimeout(() => setNoticeMessage(null), 4500);
        return;
      }

      try {
        const updated = deleteTrack(timeline, trackId, { assets: mediaAssets });

        historyRef.current.push(updated);
        updateHistoryFlags();
        persistTimeline(updated);
        setNoticeMessage(null);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to delete track.";
        setNoticeMessage(msg);
        setTimeout(() => setNoticeMessage(null), 3500);
      }
    },
    [isAgentExecuting, timeline, mediaAssets, persistTimeline, updateHistoryFlags]
  );

  // Keyboard shortcuts:
  // - Space to play/pause
  // - Ctrl+Z / Cmd+Z to undo
  // - Ctrl+Shift+Z / Cmd+Shift+Z or Ctrl+Y / Cmd+Y to redo
  // - 'S' to split
  // - 'Delete' or 'Backspace' to delete selected clip
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.closest("button, select, [role=dialog]") ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      // Spacebar: toggle playback
      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
        return;
      }

      // If agent execution is active, mutating keyboard shortcuts are disabled
      if (isAgentExecuting) {
        return;
      }

      // Undo: Ctrl+Z / Cmd+Z (without Shift)
      if ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Redo: Ctrl+Shift+Z / Cmd+Shift+Z or Ctrl+Y / Cmd+Y
      if (
        ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) ||
        ((e.key === "y" || e.key === "Y") && (e.ctrlKey || e.metaKey) && !e.altKey)
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }

      if ((e.key === "s" || e.key === "S") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (canSplit) {
          e.preventDefault();
          handleSplitClip();
        }
      }

      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        if (selectedClipId) {
          e.preventDefault();
          handleDeleteSelectedClip();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    isAgentExecuting,
    canSplit,
    handleSplitClip,
    selectedClipId,
    handleDeleteSelectedClip,
    handleUndo,
    handleRedo,
    handleTogglePlay
  ]);

  // Trimming interaction handlers
  const handleClipTrimStart = (
    clip: Clip,
    edge: "left" | "right",
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!timeline || isAgentExecuting) return;

    const startScrollLeft = scrollContainerRef.current?.scrollLeft || 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    const asset = mediaAssets.find((a) => a.id === clip.assetId);

    setTrimState({
      clip,
      edge,
      startClientX: e.clientX,
      startScrollLeft,
      previewClip: { ...clip },
      mediaDuration: asset?.duration
    });

    setSelectedClipId(clip.id);
  };

  // Drag interaction handlers
  const handleClipDragStart = (
    clip: Clip,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (!timeline || isAgentExecuting) return;

    // Find the track containing this clip
    const sourceTrack = timeline.tracks.find((t) => t.id === clip.trackId);
    if (!sourceTrack) return;

    const startScrollLeft = scrollContainerRef.current?.scrollLeft || 0;

    // Capture pointer events for reliable tracking even outside element boundaries
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    setDragState({
      clip,
      sourceTrack,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollLeft,
      hasMoved: false,
      currentTimelineStart: clip.timelineStart,
      targetTrackId: sourceTrack.id,
      targetTrackType: sourceTrack.type,
      isCompatible: true
    });

    // Selecting the clip immediately on drag start gives instant visual feedback
    setSelectedClipId(clip.id);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // 1. Handle active trim interaction
    if (trimState) {
      const deltaX = e.clientX - trimState.startClientX;
      const currentScroll = scrollContainerRef.current?.scrollLeft || 0;
      const scrollDelta = currentScroll - trimState.startScrollLeft;
      const totalPixelDisplacement = deltaX + scrollDelta;

      const result = calculateTrimmedClip({
        clip: trimState.clip,
        edge: trimState.edge,
        deltaPixels: totalPixelDisplacement,
        pps,
        mediaDuration: trimState.mediaDuration
      });

      setTrimState((prev) =>
        prev
          ? {
              ...prev,
              previewClip: {
                ...prev.clip,
                timelineStart: result.newTimelineStart,
                sourceStart: result.newSourceStart,
                sourceEnd: result.newSourceEnd
              }
            }
          : null
      );
      return;
    }

    // 2. Handle active clip drag interaction
    if (!dragState) return;

    const deltaX = e.clientX - dragState.startClientX;
    const deltaY = e.clientY - dragState.startClientY;

    // Enforce 3px movement threshold to distinguish intentional drag from a static click
    const hasMoved = dragState.hasMoved || Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3;

    // Compensate for container horizontal scroll
    const currentScroll = scrollContainerRef.current?.scrollLeft || 0;
    const scrollDelta = currentScroll - dragState.startScrollLeft;
    const totalPixelDisplacement = deltaX + scrollDelta;

    const newStart = calculateDraggedTimelineStart(
      dragState.clip.timelineStart,
      totalPixelDisplacement,
      pps
    );

    // Identify target track under cursor
    const elements = document.elementsFromPoint(e.clientX, e.clientY);
    const trackElement = elements.find((el) => el.hasAttribute("data-track-id"));

    const targetTrackId = trackElement
      ? trackElement.getAttribute("data-track-id")!
      : dragState.sourceTrack.id;

    const targetTrackType = trackElement
      ? trackElement.getAttribute("data-track-type")!
      : dragState.sourceTrack.type;

    const isCompatible = isTrackTypeCompatible(dragState.sourceTrack.type, targetTrackType);

    setDragState((prev) =>
      prev
        ? {
            ...prev,
            hasMoved,
            currentTimelineStart: newStart,
            targetTrackId,
            targetTrackType,
            isCompatible
          }
        : null
    );
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    // 1. Release active trim interaction and persist
    if (trimState) {
      if (timeline) {
        let didChange = false;
        let finalTrimTime = 0;

        if (trimState.edge === "left") {
          didChange =
            Math.abs(trimState.previewClip.timelineStart - trimState.clip.timelineStart) > 0.001;
          finalTrimTime = trimState.previewClip.timelineStart;
        } else {
          const originalEnd =
            trimState.clip.timelineStart + (trimState.clip.sourceEnd - trimState.clip.sourceStart);
          const newEnd =
            trimState.previewClip.timelineStart +
            (trimState.previewClip.sourceEnd - trimState.previewClip.sourceStart);
          didChange = Math.abs(newEnd - originalEnd) > 0.001;
          finalTrimTime = newEnd;
        }

        if (didChange) {
          setIsPlaying(false);
          try {
            const updated = trimClip(
              timeline,
              trimState.clip.id,
              trimState.edge,
              finalTrimTime,
              { assets: mediaAssets }
            );
            historyRef.current.push(updated);
            updateHistoryFlags();
            persistTimeline(updated);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Failed to trim clip.";
            setNoticeMessage(msg);
            setTimeout(() => setNoticeMessage(null), 3500);
          }
        }
      }

      setTrimState(null);
      return;
    }

    // 2. Release active clip drag interaction and persist
    if (!dragState || !timeline) return;

    if (dragState.hasMoved) {
      if (!dragState.isCompatible) {
        setNoticeMessage(
          `Cannot move clip: destination track (${dragState.targetTrackType}) is incompatible with ${dragState.sourceTrack.type} media.`
        );
        setTimeout(() => setNoticeMessage(null), 3500);
      } else {
        const startChanged =
          Math.abs(dragState.currentTimelineStart - dragState.clip.timelineStart) > 0.001;
        const trackChanged = dragState.targetTrackId !== dragState.sourceTrack.id;

        if (startChanged || trackChanged) {
          setIsPlaying(false);
          try {
            // Apply move using shared timeline moveClip operation
            const updated = moveClip(
              timeline,
              dragState.clip.id,
              dragState.currentTimelineStart,
              dragState.targetTrackId,
              { assets: mediaAssets }
            );
            historyRef.current.push(updated);
            updateHistoryFlags();
            persistTimeline(updated);
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Failed to move clip.";
            setNoticeMessage(msg);
            setTimeout(() => setNoticeMessage(null), 3500);
          }
        }
      }
    }

    setDragState(null);
  };

  const handlePointerCancel = () => {
    setTrimState(null);
    setDragState(null);
  };

  const frameRate = timeline?.settings?.frameRate ?? 30;
  const selectedSource = mediaAssets.find(asset => asset.id === selectedAssetId);
  const visibleAssets = mediaAssets.filter(asset => asset.originalName.toLowerCase().includes(sourceQuery.trim().toLowerCase()));
  const editIndex = (timeline?.tracks ?? []).flatMap(track => track.clips.map(clip => ({clip, track})))
    .sort((a,b) => a.clip.timelineStart - b.clip.timelineStart);
  function updateSettings(changes: Partial<Timeline["settings"]>) {
    if (!timeline || isAgentExecuting) return;
    const updated = {...timeline,settings:{...timeline.settings,...changes}};
    historyRef.current.push(updated);
    updateHistoryFlags();
    persistTimeline(updated);
  }
  function duplicateSelectedClip() {
    if (!timeline || !selectedClipInfo || isAgentExecuting) return;
    const { clip, track } = selectedClipInfo;
    const start = track.clips.reduce((end, item) => Math.max(end, item.timelineStart + item.sourceEnd - item.sourceStart), 0);
    try {
      const id = crypto.randomUUID();
      const next = addClip(timeline, { ...clip, id, timelineStart: start }, { assets: mediaAssets });
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      setSelectedClipId(id);
      handleSeek(start);
    } catch (err) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not duplicate the selected clip.");
    }
  }
  function coverWithBroll() {
    if (!timeline || !selectedSource || isAgentExecuting) return;
    const base = {...timeline, tracks: timeline.tracks.filter(t => t.role !== "broll")};
    const shot = findActiveVideoClipAtTime(base, currentTime);
    if (!shot) {
      setNoticeMessage("Place the playhead on the shot you want to cover.");
      return;
    }
    const id = crypto.randomUUID();
    try {
      const next = addBrollOverlay(timeline, {id, assetId:selectedSource.id, timelineStart:currentTime,
        sourceStart:0, sourceEnd:Math.min(selectedSource.duration, shot.timeRemainingInClip), name:selectedSource.originalName}, {assets:mediaAssets});
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      setSelectedClipId(id);
    } catch (error) {
      setNoticeMessage(error instanceof Error ? error.message : "Could not add B-roll.");
    }
  }
  function appendSource(range?: SourceRange, insertAtPlayhead = false) {
    if (!timeline || !selectedSource || isAgentExecuting) return false;
    try {
      let base = timeline;
      const populated = base.tracks.filter(item => item.clips.length);
      if (insertAtPlayhead && (populated.length > 1 || populated.some(item => item.type !== "video" || item.enabled === false))) {
        throw new Error("Insert shot needs a single populated video track so other layers stay in sync.");
      }
      let track = insertAtPlayhead ? populated[0] : undefined;
      track ??= base.tracks.find(item => item.type === "video" && item.role !== "broll" && item.enabled !== false);
      if (!track) {
        base = addTrack(base, { type: "video", name: generateDefaultTrackName(base, "video") });
        track = base.tracks[base.tracks.length - 1];
      }
      const start = insertAtPlayhead ? currentTime : getTimelineDuration(base);
      const sourceStart = range?.start ?? 0;
      const sourceEnd = Math.min(range?.end ?? selectedSource.duration, selectedSource.duration);
      if (insertAtPlayhead) {
        const crossing = track.clips.find(c => c.timelineStart < start && c.timelineStart + c.sourceEnd - c.sourceStart > start);
        if (crossing) base = splitClipWithResult(base, crossing.id, start, { assets: mediaAssets }).timeline;
        const targetId = track.id;
        base = { ...base, tracks: base.tracks.map(item => item.id !== targetId ? item : {
          ...item, clips: item.clips.map(c => c.timelineStart < start ? c : { ...c, timelineStart: c.timelineStart + sourceEnd - sourceStart })
        }) };
      }
      const id = crypto.randomUUID();
      const updated = addClip(base, { id, trackId: track.id, assetId: selectedSource.id, sourceStart, sourceEnd,
        timelineStart: start, name: range?.name ?? selectedSource.originalName }, { assets: mediaAssets });
      historyRef.current.push(updated);
      updateHistoryFlags();
      persistTimeline(updated);
      setSelectedClipId(id);
      handleSeek(start);
      return true;
    } catch (err) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not append the source.");
      return false;
    }
  }
  return (
    <div className={`editing-desk ${isAgentOpen ? "" : "agent-collapsed"}`}>
      <aside className="source-bin" aria-label="Source media">
        <header className="dock-heading desk-tabs" aria-label="Source browser">
          <button aria-pressed={binView === "media"} onClick={()=>setBinView("media")}>Media bin</button>
          <button aria-pressed={binView === "index"} onClick={()=>setBinView("index")}>Edit index</button>
        </header>
        {binView === "index" ? <div className="desk-index">
          {editIndex.map(({clip,track})=><button key={clip.id} aria-pressed={selectedClipId===clip.id} onClick={()=>{
            handleSelectClip(clip.id); handleSeek(clip.timelineStart); setIsPlaying(false); setIsAgentOpen(true); setSidePanel("inspector");
          }}><time>{formatTimeCode(clip.timelineStart)}</time><span>{clip.name || assetNames[clip.assetId] || track.name}</span></button>)}
          {!editIndex.length && <p>Clips appear here in playback order.</p>}
        </div> : <>
        <button className="import-source" onClick={onImport} disabled={isUploading}>{isUploading ? "Importing…" : "+ Import footage"}</button>
        {mediaAssets.length > 0 && <input aria-label="Search media" className="desk-search" placeholder="Search media…" type="search" value={sourceQuery} onChange={e=>setSourceQuery(e.target.value)}/>}
        <div className="source-list">
          {mediaAssets.length > 0 && !visibleAssets.length && <small>No matching clips.</small>}
          {isLoadingMedia && <small>Loading media…</small>}
          {!isLoadingMedia && !mediaAssets.length && <small>Your imported clips appear here.</small>}
          {visibleAssets.map(asset => <button key={asset.id} className="source-row" aria-pressed={asset.id === selectedAssetId} onClick={() => { lastSoughtAsset.current = asset.id; onSelectAsset(asset); setIsAgentOpen(true); setSidePanel("source"); }}>
            <span className="source-frame" aria-hidden="true">▷</span>
            <span><strong>{asset.originalName}</strong><small>{asset.width} × {asset.height} · {formatTimeCode(asset.duration)}</small></span>
          </button>)}
        </div>
        </>}
      </aside>
      <section className="monitor-dock" aria-label="Program monitor">
        <header className="dock-heading"><h2>Program monitor</h2>
          <div><button className="agent-toggle" aria-expanded={isAgentOpen} onClick={() => setIsAgentOpen(value => !value)}>{isAgentOpen ? "Hide sidebar" : "Show sidebar"}</button>
          <button className="desk-export" disabled={!timeline} onClick={() => setIsExportModalOpen(true)}>Export MP4</button></div>
        </header>
        {timeline ? (<TimelinePreview
        projectId={projectId}
        timeline={timeline}
        currentTime={currentTime}
        totalDuration={timelineDuration}
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        mediaAssets={mediaAssets}
        frameRate={frameRate}
      />

) : <div className="empty-monitor"><span className="monitor-frame" aria-hidden="true">▷</span>
          <strong>{isLoading ? "Loading sequence…" : "No footage in sequence"}</strong><small>Import a source clip to preview your edit.</small></div>}
      </section>
      <aside className="agent-dock" hidden={!isAgentOpen} aria-label="Editing sidebar">
        <header className="dock-heading desk-tabs" aria-label="Editing tools">
          <button aria-pressed={sidePanel==="agent"} onClick={()=>setSidePanel("agent")}>Edit agent</button>
          <button aria-pressed={sidePanel==="source"} onClick={()=>setSidePanel("source")}>Source</button>
          <button aria-pressed={sidePanel==="effects"} onClick={()=>setSidePanel("effects")}>Effects</button>
          <button aria-pressed={sidePanel==="inspector"} onClick={()=>setSidePanel("inspector")}>Inspector</button>
        </header>
        {sidePanel === "source" && <section className="source-inspector" aria-label="Source tools">
          {selectedSource ? <>
            <header className="source-identity">
              <h3>{selectedSource.originalName}</h3>
              <p>{[selectedSource.videoCodec?.toUpperCase(), selectedSource.width && selectedSource.height
                ? `${selectedSource.width} × ${selectedSource.height}` : null,
                selectedSource.frameRate && `${selectedSource.frameRate} fps`].filter(Boolean).join(" · ")}</p>
            </header>
            <h4>Timeline placement</h4>
            <div className="source-placement">
              <button disabled={!timeline || isAgentExecuting} onClick={() => appendSource()}>
                <i aria-hidden="true" className="placement-glyph append"/><span>Append to timeline</span><small>End</small>
              </button>
              <button disabled={!timeline || isAgentExecuting} onClick={() => appendSource(undefined, true)}
                title="Insert the source and shift later clips">
                <i aria-hidden="true" className="placement-glyph insert"/><span>Insert shot</span><small>Playhead</small>
              </button>
              <button disabled={!timeline || isAgentExecuting} onClick={coverWithBroll}
                title="Cover the picture and retain the original dialogue">
                <i aria-hidden="true" className="placement-glyph overlay"/><span>Add B-roll</span><small>Playhead</small>
              </button>
            </div>
            <SourceAnalysis key={selectedSource.id} projectId={projectId} assetId={selectedSource.id}
              canAppend={!!timeline && !isAgentExecuting} onAppend={appendSource}/>
          </> : <p>Select a clip in the media bin to edit or analyze it.</p>}
        </section>}
        {sidePanel === "effects" && <EffectLibrary settings={timeline?.settings} locked={isAgentExecuting} onChange={updateSettings}/>}
        {sidePanel === "inspector" && <div className="desk-inspector">
          <h3>Sequence format</h3>
          {timeline ? <>
            <label>Frame rate<select disabled={isAgentExecuting} value={frameRate} onChange={e=>updateSettings({frameRate:Number(e.target.value)})}>
              {Array.from(new Set([24,25,30,50,60,frameRate])).sort((a,b)=>a-b).map(rate=><option key={rate} value={rate}>{rate} fps</option>)}
            </select></label>
            <label>Frame size<select disabled={isAgentExecuting} value={timeline.settings.width+"x"+timeline.settings.height} onChange={e=>{
              const [width,height]=e.target.value.split("x").map(Number); updateSettings({width,height});
            }}>
              {Array.from(new Set([timeline.settings.width+"x"+timeline.settings.height,"1920x1080","1080x1920","1080x1080","1280x720"])).map(size=><option key={size} value={size}>{size.replace("x"," × ")}</option>)}
            </select></label>

            <p>{timeline.tracks.length} tracks · {editIndex.length} clips</p></> : <p>Import footage to set the sequence format.</p>}
          {timeline && <TimelineVersions timeline={timeline} disabled={isAgentExecuting || saveStatus==="saving" || !!saveQueueRef.current?.isBusy()} onBusy={setIsAgentExecuting}
            onRestore={saved=>{
              saveQueueRef.current?.setLastSavedTimeline(saved);
              historyRef.current.push(saved);updateHistoryFlags();
              setTimeline(saved);setIsPlaying(false);setCurrentTime(0);setSelectedClipId(null);
            }}/>}
          <h3>Selected clip</h3>
          {selectedClipInfo ? <><strong>{selectedClipInfo.clip.name || assetNames[selectedClipInfo.clip.assetId]}</strong>
            <dl><dt>Track</dt><dd>{selectedClipInfo.track.name}</dd><dt>Sequence start</dt><dd>{formatTimeCode(selectedClipInfo.clip.timelineStart)}</dd>
            <dt>Duration</dt><dd>{formatClipDuration(selectedClipInfo.clip.sourceEnd-selectedClipInfo.clip.sourceStart)}</dd>
            <dt>Source range</dt><dd>{selectedClipInfo.clip.sourceStart.toFixed(2)}–{selectedClipInfo.clip.sourceEnd.toFixed(2)} s</dd></dl>
            <button className="agent-toggle" onClick={handleDeselect}>Deselect clip</button></> : <p>Select a clip on the timeline or in the edit index to inspect it.</p>}
        </div>}
        <div hidden={sidePanel!=="agent"}><AgentAssistantPanel selection={{playhead:currentTime, revision:timeline?.revision ?? 1,
          sourceId:selectedAssetId, clipId:selectedClipId ?? undefined, visibleSourceIds:visibleAssets.slice(0,32).map(asset=>asset.id)}} projectId={projectId} timeline={timeline} mediaAssets={mediaAssets}
          onApplyExecution={handleApplyAgentExecution} onRefreshTimeline={loadTimeline} onBeforeApprove={handleBeforeApprove}
          onExecutionStateChange={setIsAgentExecuting} onClose={() => setIsAgentOpen(false)} /></div>
      </aside>
      {timeline ? <div className="timeline-editor-wrapper sequence-dock">
        <TimelineToolbar
          frameRate={frameRate}
          zoom={zoom}
          saveStatus={saveStatus}
          saveError={saveError}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          canSplit={canSplit}
          onSplit={handleSplitClip}
          canDelete={Boolean(selectedClipId)}
          onDelete={handleDeleteSelectedClip}
          onDuplicate={duplicateSelectedClip}
          onAddTrack={handleAddTrack}
          isAgentExecuting={isAgentExecuting}
          onZoomChange={setZoom}
          onResetZoom={handleResetZoom}
        />

      {/* Warning Notice Banner (e.g. incompatible track drag) */}
      {noticeMessage && (
        <div className="timeline-notice-banner">
          <span>⚠️ {noticeMessage}</span>
          <button
            style={{ background: "none", border: "none", color: "#fca5a5", cursor: "pointer", fontWeight: 700 }}
            onClick={() => setNoticeMessage(null)}
          >
            ✕
          </button>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        className="timeline-scroll-container"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {/* Playhead spans ruler and all tracks */}
        <TimelinePlayhead
          currentTime={currentTime}
          pps={pps}
          headerWidth={200}
        />

        {/* Time Ruler */}
        <TimelineRuler
          timelineDuration={timelineDuration}
          pps={pps}
          timelineWidth={timelineWidth}
          onSeek={handleSeek}
          onDeselect={handleDeselect}
        />

        {/* Track Rows */}
        <div className="timeline-tracks-wrapper">
          {timeline.tracks.length === 0 ? (
            <div className="timeline-empty-tracks-card">
              <div style={{ fontSize: "1.75rem", marginBottom: "0.5rem" }}>🎬</div>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: "0.25rem" }}>
                No Tracks on Timeline
              </div>
              <div style={{ color: "var(--text-muted)", fontSize: "0.85rem", marginBottom: "1rem" }}>
                Add a video, audio, or caption track to start editing
              </div>
              <div style={{ display: "flex", gap: "0.5rem", justifyContent: "center" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleAddTrack("video")}
                >
                  ＋ Video Track
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleAddTrack("audio")}
                >
                  ＋ Audio Track
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleAddTrack("caption")}
                >
                  ＋ Caption Track
                </button>
              </div>
            </div>
          ) : (
            <>
              {timeline.tracks.map((track, trackIdx) => {
                const isDropTarget = dragState?.hasMoved && dragState.targetTrackId === track.id;
                return (
                  <TimelineTrack
                    key={track.id}
                    track={track}
                    pps={pps}
                    timelineWidth={timelineWidth}
                    assetNames={assetNames}
                    selectedClipId={selectedClipId}
                    visiblePixels={visiblePixels}
                    draggedClipId={dragState?.hasMoved ? dragState.clip.id : null}
                    draggedTimelineStart={
                      dragState?.hasMoved ? dragState.currentTimelineStart : undefined
                    }
                    trimClipId={trimState?.clip.id || null}
                    trimPreviewClip={trimState?.previewClip}
                    isCurrentDropTarget={Boolean(isDropTarget)}
                    isDropCompatible={dragState ? dragState.isCompatible : true}
                    isFirstTrack={trackIdx === 0}
                    isLastTrack={trackIdx === timeline.tracks.length - 1}
                    onSeek={handleSeek}
                    onSelectClip={handleSelectClip}
                    onDeselect={handleDeselect}
                    onClipDragStart={handleClipDragStart}
                    onClipTrimStart={handleClipTrimStart}
                    onRenameTrack={handleRenameTrack}
                    onMoveTrack={handleMoveTrack}
                    onDeleteTrack={handleDeleteTrack}
                  />
                );
              })}
            </>
          )}
        </div>
      </div>
    </div> : <section className="sequence-dock empty-sequence-dock">
      <header className="dock-heading"><h2>Timeline</h2><span>00:00.00</span></header>
      {error ? <div role="alert">{error} <button onClick={loadTimeline}>Retry</button></div> :
        <p>{isLoading ? "Loading timeline…" : "Import footage to assemble your first sequence."}</p>}
      {!error && !isLoading && mediaAssets.length > 0 && <button onClick={() => handleInitializeTimeline(mediaAssets)}>Assemble timeline</button>}
    </section>}

    {/* Export to MP4 Modal */}
    <TimelineExportModal
      projectId={projectId}
      isOpen={isExportModalOpen}
      onClose={() => setIsExportModalOpen(false)}
      timeline={timeline}
    />
  </div>
);
};
