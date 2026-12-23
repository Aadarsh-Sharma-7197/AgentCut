import {fetchMediaAssets} from "../../api/media";
import { ToolPicker, type EditingTool } from "./ToolPicker";
import { Button } from "../ui/controls";
import { Download, PanelRight, X } from "lucide-react";
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { Timeline, MediaAsset, Clip, Track, TrackType } from "@agentcut/shared";
import {
  getTimelineDuration,
  transitions, cutDuration, setClipEffects, type CutTransition,
  neutralClipEffects,
  type ClipEffects,
  moveClip,
  splitClipWithResult,
  trimClip,
  deleteClip,
  addTrack,
  addClip,
  addBrollOverlay,
  removeSourceTake,
  addMusicBed,
  findActiveVideoClipAtTime,
  createEmptyTimeline,
  renameTrack,
  reorderTrack,
  deleteTrack,
  generateDefaultTrackName,
  TimelineHistory,
  addMotionItem,
  updateMotionItem,
  removeMotionItem,
  MAX_MOTION_TEXT_LENGTH,
  type MotionItem,
  type UpdateMotionItemPatch,
  projectSourceBeatsToTimeline,
  snapTimeToVisibleBeats
} from "@agentcut/shared";
import { fetchProjectTimeline, saveProjectTimeline } from "../../api/timeline";
import { fetchProjectShortsApi, generateShortsFromMasterApi, saveProjectShortApi, type ProjectShort } from "../../api/shorts";
import {
  createDraftApi,
  getLatestDraftApi,
  getDraftByIdApi,
  startFirstCutApi,
  getFirstCutJobApi,
  getLatestFirstCutJobApi,
  cancelFirstCutJobApi,
  type FirstCutJobClientDTO
} from "../../api/drafts";
import type { CreativeDraft } from "@agentcut/shared";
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
import { AudioMixer } from "./AudioMixer";
import { BeatInspector, type BeatMapClientData } from "./BeatInspector";
import { GenerateBroll } from "./GenerateBroll";
import { CaptionEditor } from "./CaptionEditor";
import { EffectLibrary } from "./EffectLibrary";
import { TimelineVersions } from "./TimelineVersions";
import { TimelinePreview } from "./TimelinePreview";
import { TimelineToolbar, type SaveStatus } from "./TimelineToolbar";
import { TimelineRuler } from "./TimelineRuler";
import { TimelineTrack } from "./TimelineTrack";
import { TimelinePlayhead } from "./TimelinePlayhead";
import { MotionLane } from "./MotionLane";
import { MotionInspector } from "./MotionInspector";
import { TimelineExportModal } from "./TimelineExportModal";
import { AgentAssistantPanel } from "../agent/AgentAssistantPanel";
import { DraftReviewStage } from "../agent/DraftReviewStage";
import type { ApproveAgentRequestResponse } from "../../api/agent";
import "./timeline.css";
import { SourceAnalysis } from "../SourceAnalysis";
import type { SourceRange } from "../SourceMoments";
import { consumeInitialProjectBrief } from "../StudioComposer";

interface TimelineEditorProps {
  projectId: string;
  mediaAssets: MediaAsset[];
  selectedAssetId?: string;
  onSelectAsset: (asset: MediaAsset) => void;
  onGeneratedAsset:(asset:MediaAsset)=>void;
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
  selectedAssetId, onSelectAsset, onGeneratedAsset, onImport, isUploading, isLoadingMedia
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
  const [selectedMotionId, setSelectedMotionId] = useState<string | null>(null);
  const [motionDraft, setMotionDraft] = useState<MotionItem | null>(null);
  const [beatMap, setBeatMap] = useState<BeatMapClientData | null>(null);
  const [showBeatMarkers, setShowBeatMarkers] = useState<boolean>(true);
  const [snapToBeats, setSnapToBeats] = useState<boolean>(true);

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
  const [captionPreview,setCaptionPreview]=useState<Partial<Timeline["settings"]>>();
  const [compareClip,setCompareClip]=useState(false);
  const [takePreview,setTakePreview]=useState<Timeline>();
  const [loopCut,setLoopCut]=useState(false);
  const [effectDraft,setEffectDraft] = useState<ClipEffects | null>(null);
  const [sidePanel, setSidePanel] = useState<EditingTool>("agent");
  const [binView, setBinView] = useState<"media" | "index">("media");
  const [sourceQuery, setSourceQuery] = useState("");
  const [isAgentOpen, setIsAgentOpen] = useState(()=>!window.matchMedia("(max-width: 760px)").matches);
  const [captionSelection,setCaptionSelection]=useState<{assetId:string;segmentId:number}>();
  const [captionStop,setCaptionStop]=useState<number>();
  const sidebarToggle=useRef<HTMLButtonElement>(null);
  useEffect(()=>{setCaptionStop(undefined);},[sidePanel,selectedClipId,selectedAssetId]);
  const closeTools=useCallback(()=>{
    setIsAgentOpen(false);
    setCaptionPreview(undefined);
    setCaptionStop(undefined);
    setLoopCut(false);
    if(loopCut || captionStop!==undefined)setIsPlaying(false);
    sidebarToggle.current?.focus({preventScroll:true});
  },[loopCut,captionStop]);
  useEffect(()=>{
    if(!isAgentOpen)return;
    function escape(event:KeyboardEvent){
      if(event.key==="Escape" && !event.defaultPrevented && !document.querySelector('[aria-modal="true"]')) closeTools();
    }
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[isAgentOpen,closeTools]);
  const toolsBody=useRef<HTMLDivElement>(null);
  useEffect(()=>{toolsBody.current?.scrollTo(0,0);},[sidePanel]);
  const [isAgentExecuting, setIsAgentExecuting] = useState<boolean>(false);
  const [pendingInitialPrompt, setPendingInitialPrompt] = useState<string | undefined>(undefined);
  const [activeDraft, setActiveDraft] = useState<(CreativeDraft & { stale?: boolean }) | null>(null);
  const [showDraftStage, setShowDraftStage] = useState<boolean>(false);
  const [firstCutJob, setFirstCutJob] = useState<FirstCutJobClientDTO | null>(null);
  const lastSynchronizedExecutionId = useRef<string | null>(null);
  const [shorts, setShorts] = useState<ProjectShort[]>([]);
  const [activeShortId, setActiveShortId] = useState<string | null>(null);
  const [generatingShorts, setGeneratingShorts] = useState<boolean>(false);
  const activeShortIdRef = useRef<string | null>(null);
  const masterTimelineRef = useRef<Timeline | null>(null);
  const historiesBySeqRef = useRef<Record<string, TimelineHistory>>({});

  const getSequenceHistory = useCallback((seqKey: string, seedTimeline: Timeline) => {
    if (!historiesBySeqRef.current[seqKey]) {
      const h = new TimelineHistory({ maxHistory: 50 });
      h.init(seedTimeline);
      historiesBySeqRef.current[seqKey] = h;
    }
    return historiesBySeqRef.current[seqKey];
  }, []);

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
      const primaryAsset =
        assetsToUse.find(a => !!a.videoCodec && a.role !== "reference" && !a.excludeFromExport && a.role !== "cutaway") ??
        assetsToUse.find(a => !!a.videoCodec && a.role !== "reference" && !a.excludeFromExport);
      if (!primaryAsset) return;
      setIsLoading(true);
      setError(null);
      hasAutoInitialized.current = true;
      try {
        const seed = consumeInitialProjectBrief(projectId);
        const duration = primaryAsset.duration || 10;
        const dims =
          seed?.format === "9:16"
            ? { width: 1080, height: 1920, cropXOffset: 0 }
            : seed?.format === "1:1"
              ? { width: 1080, height: 1080 }
              : { width: primaryAsset.width || 1920, height: primaryAsset.height || 1080 };
        const baseTl = createEmptyTimeline({
          projectId,
          settings: {
            frameRate: 30,
            ...(seed?.format === "9:16" ? {cropXOffset:0} : {}),
            width: dims.width,
            height: dims.height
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
        masterTimelineRef.current = saved;
        setTimeline(saved);
        historyRef.current = getSequenceHistory("master", saved);
        historyRef.current.init(saved);
        updateHistoryFlags();
        saveQueueRef.current?.setLastSavedTimeline(saved);
        if (seed?.brief) {
          setIsAgentOpen(true);
          setSidePanel("agent");
          try {
            const job = await startFirstCutApi(projectId, {
              prompt: seed.brief,
              clientRequestId: `firstcut-${projectId}-${seed.createdAt}`,
              format: seed.format,
              targetDurationSeconds: seed.targetDurationSeconds,
              preferences: { autoStock: seed.autoStock, semanticReview: seed.semanticReview, syncBeatsWithMusic: Boolean(seed.syncBeatsWithMusic) }
            });
            setFirstCutJob(job);
          } catch {
            try {
              const draft = await createDraftApi(projectId, {
                prompt: seed.brief,
                format: seed.format,
                targetDurationSeconds: seed.targetDurationSeconds
              });
              setActiveDraft(draft);
              setShowDraftStage(true);
            } catch {
              setPendingInitialPrompt(seed.brief);
            }
          }
        }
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
      const [data, shortsRes, latestDraft, latestFirstCut] = await Promise.all([
        fetchProjectTimeline(projectId),
        fetchProjectShortsApi(projectId).catch(() => ({ shorts: [] as ProjectShort[], requested: 3 })),
        getLatestDraftApi(projectId).catch(() => null),
        getLatestFirstCutJobApi(projectId).catch(() => null)
      ]);
      activeShortIdRef.current = null;
      setActiveShortId(null);
      setShorts(shortsRes.shorts);
      if (latestDraft && !(latestDraft as CreativeDraft & { approvedExecutionId?: string }).approvedExecutionId) {
        setActiveDraft(latestDraft);
      } else {
        setActiveDraft(null);
      }
      setFirstCutJob(latestFirstCut);
      masterTimelineRef.current = data;
      setTimeline(data);
      if (data) {
        hasAutoInitialized.current = true;
        historiesBySeqRef.current = {};
        historyRef.current = getSequenceHistory("master", data);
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

  // Bounded poll of active durable First-Cut Orchestration job with clean unmount cancellation
  useEffect(() => {
    if (!firstCutJob) return;
    if (firstCutJob.stage === "ready_for_review" || firstCutJob.stage === "failed" || firstCutJob.stage === "canceled") {
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const updated = await getFirstCutJobApi(projectId, firstCutJob.id);
        if (!active) return;
        if (updated.stage === "ready_for_review" && updated.draftId) {
          const draft = await getDraftByIdApi(projectId, updated.draftId);
          if (active && draft && updated.preferences?.autoStock) {
            const refreshed = await fetchMediaAssets(projectId);
            if (active) refreshed.filter(a=>a.role==="cutaway" && !mediaAssets.some(old=>old.id===a.id)).forEach(onGeneratedAsset);
          }
          if (active && draft) {
            setActiveDraft(draft);
            setShowDraftStage(true);
          }
        }
        // Updating this dependency tears down the poll. Publish only after
        // the ready draft and newly imported media have both arrived.
        if (active) setFirstCutJob(updated);
      } catch {
        if (active) {
          setNoticeMessage("First cut still pending. Retrying the project connection…");
          setFirstCutJob({...firstCutJob});
        }
      }
    }, 850);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [firstCutJob, projectId]);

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

        if (activeShortIdRef.current) {
          activeShortIdRef.current = null;
          setActiveShortId(null);
          const masterBase = masterTimelineRef.current ?? committedTimeline;
          historyRef.current = getSequenceHistory("master", masterBase);
        }

        // 3. Synchronize saveQueue with confirmed authoritative timeline
        masterTimelineRef.current = committedTimeline;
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
    setSelectedMotionId(null);
  };

  const handleSelectMotion = useCallback((motionId: string | null) => {
    setSelectedMotionId(motionId);
    if (motionId) {
      setSelectedClipId(null);
      setSidePanel("graphics");
      setIsAgentOpen(true);
    }
  }, []);

  const handleDeselect = () => {
    setSelectedClipId(null);
    setSelectedMotionId(null);
  };

  // Initialize persistence queue
  useEffect(() => {
    saveQueueRef.current = new TimelineSaveQueue({
      saveFn: async (payload) => {
        const sid = activeShortIdRef.current;
        if (sid) {
          const saved = await saveProjectShortApi(projectId, sid, payload);
          setShorts((prev) => prev.map((s) => (s.id === sid ? saved : s)));
          return saved.timeline;
        }
        const saved = await saveProjectTimeline(projectId, payload);
        masterTimelineRef.current = saved;
        return saved;
      },
      onSaveStart: () => {
        setSaveStatus("saving");
        setSaveError(null);
      },
      onSaveSuccess: (saved) => {
        setTimeline(saved);
        if (!activeShortIdRef.current) {
          masterTimelineRef.current = saved;
        }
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

  const handleSwitchSequence = useCallback(
    async (short: ProjectShort | null) => {
      if (isAgentExecuting) return;
      if (saveQueueRef.current && saveQueueRef.current.isBusy()) {
        await saveQueueRef.current.waitForIdle();
      }
      if (!activeShortIdRef.current && timeline) {
        masterTimelineRef.current = timeline;
      } else if (activeShortIdRef.current && timeline) {
        const currentSid = activeShortIdRef.current;
        setShorts((prev) => prev.map((s) => (s.id === currentSid ? { ...s, timeline } : s)));
      }
      const nextId = short ? short.id : null;
      activeShortIdRef.current = nextId;
      setActiveShortId(nextId);

      const targetTimeline = short
        ? short.timeline
        : (masterTimelineRef.current ?? (await fetchProjectTimeline(projectId)));
      if (!targetTimeline) return;

      historyRef.current = getSequenceHistory(nextId ?? "master", targetTimeline);
      updateHistoryFlags();
      saveQueueRef.current?.setLastSavedTimeline(targetTimeline);
      setTimeline(targetTimeline);
      setIsPlaying(false);
      setCurrentTime(0);
      setSelectedClipId(null);
      setNoticeMessage(null);
    },
    [getSequenceHistory, isAgentExecuting, projectId, timeline, updateHistoryFlags]
  );

  const handleGenerateMasterShorts = useCallback(async () => {
    if (generatingShorts || isAgentExecuting || !timeline) return;
    setGeneratingShorts(true);
    try {
      if (saveQueueRef.current && saveQueueRef.current.isBusy()) {
        await saveQueueRef.current.waitForIdle();
      }
      const res = await generateShortsFromMasterApi(projectId, 3);
      setShorts(res.shorts);
      if (res.limitationReason) {
        setNoticeMessage(res.limitationReason);
      } else if (res.shorts.length > 0) {
        setNoticeMessage(`Derived ${res.shorts.length} editable 9:16 Shorts from edited master.`);
      }
    } catch (err) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not generate Shorts from master.");
    } finally {
      setGeneratingShorts(false);
    }
  }, [generatingShorts, isAgentExecuting, projectId, timeline]);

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
      setSelectedMotionId((curr) =>
        curr && prev.settings.motionItems?.some((m) => m.id === curr) ? curr : null
      );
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
      setSelectedMotionId((curr) =>
        curr && next.settings.motionItems?.some((m) => m.id === curr) ? curr : null
      );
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
          target.closest("button, select, [role=dialog], [role=menu]") ||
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

      if ((e.key === "d" || e.key === "D") && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        if (selectedMotionId) {
          e.preventDefault();
          handleDuplicateMotion(selectedMotionId);
        }
        return;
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
        } else if (selectedMotionId) {
          e.preventDefault();
          handleRemoveMotion(selectedMotionId);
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
    selectedMotionId,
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

    const rawNewStart = calculateDraggedTimelineStart(
      dragState.clip.timelineStart,
      totalPixelDisplacement,
      pps
    );
    const beatSnap = snapToBeats && projectedBeats.length > 0
      ? snapTimeToVisibleBeats(rawNewStart, projectedBeats, Math.min(0.14, 12 / Math.max(10, pps)))
      : { snapped: false, time: rawNewStart };
    const newStart = beatSnap.snapped ? beatSnap.time : rawNewStart;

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

  const projectedBeats = useMemo(
    () => (timeline && beatMap?.reliable && beatMap.beats.length > 0
      ? projectSourceBeatsToTimeline(timeline, beatMap.assetId, beatMap.beats)
      : []),
    [timeline, beatMap]
  );
  const handleApplyApprovedBeatTimeline = useCallback(
    (committedTimeline: Timeline, executionId: string, appliedCount: number) => {
      try {
        if (lastSynchronizedExecutionId.current === executionId) return;
        setIsPlaying(false);
        masterTimelineRef.current = committedTimeline;
        saveQueueRef.current?.setLastSavedTimeline(committedTimeline);
        historyRef.current.push(committedTimeline);
        updateHistoryFlags();
        setTimeline(committedTimeline);
        lastSynchronizedExecutionId.current = executionId;
        setNoticeMessage(`Applied ${appliedCount} beat-synced adjustment(s) (Rev ${committedTimeline.revision}). Undo anytime with Ctrl+Z.`);
        setTimeout(() => setNoticeMessage(null), 3500);
      } finally {
        setIsAgentExecuting(false);
      }
    },
    [updateHistoryFlags]
  );
  const frameRate = timeline?.settings?.frameRate ?? 30;
  const selectedSource = mediaAssets.find(asset => asset.id === selectedAssetId);
  const captionSource=mediaAssets.find(a=>a.id===selectedClipInfo?.clip.assetId) ?? selectedSource;
  const visibleAssets = mediaAssets.filter(asset => asset.originalName.toLowerCase().includes(sourceQuery.trim().toLowerCase()));
  const editIndex = (timeline?.tracks ?? []).flatMap(track => track.clips.map(clip => ({clip, track})))
    .sort((a,b) => a.clip.timelineStart - b.clip.timelineStart);
  const effectClip = selectedClipInfo?.track.type === "video" ? selectedClipInfo.clip : undefined;
  const orderedShots=useMemo(()=>selectedClipInfo?.track.clips.slice().sort((a,b)=>a.timelineStart-b.timelineStart) ?? [],[selectedClipInfo?.track]);
  const previousShot=orderedShots[orderedShots.findIndex(c=>c.id===effectClip?.id)-1];
  const effectValues=effectDraft ?? effectClip?.effects ?? neutralClipEffects;
  const transitionLimit=effectClip ? cutDuration(previousShot,effectClip,effectValues.transition) : 0;
  useEffect(() => setEffectDraft(null), [sidePanel,selectedClipId,timeline]);
  useEffect(()=>{setCaptionPreview(undefined);setLoopCut(false);setCompareClip(false);},[timeline,sidePanel,selectedClipId,selectedAssetId]);
  useEffect(()=>{
    if (loopCut && isPlaying && effectClip && currentTime>=Math.min(timelineDuration,effectClip.timelineStart+.6)-.04) handleSeek(Math.max(0,effectClip.timelineStart-(effectValues.transitionSeconds ?? .4)-.4));
  },[loopCut,isPlaying,effectClip,currentTime,timelineDuration,effectValues.transitionSeconds,handleSeek]);
  useEffect(()=>{
    if(captionStop!==undefined && currentTime>=captionStop && isPlaying){
      setIsPlaying(false);setCaptionStop(undefined);
    }
  },[captionStop,currentTime,isPlaying]);
  useEffect(()=>{setTakePreview(undefined);},[timeline,sidePanel,isAgentOpen]);
  useEffect(()=>{setMotionDraft(null);},[timeline,sidePanel,selectedMotionId]);
  const previewTimeline = useMemo(() => {
    const base = takePreview && sidePanel==="generate" ? takePreview : timeline && captionPreview && sidePanel==="captions" ? {...timeline,settings:{...timeline.settings,...captionPreview}}
      : timeline && effectClip && compareClip ? setClipEffects(timeline,effectClip.id,{...neutralClipEffects,zoom:0,vignette:0,warmth:0,contrast:0,transition:"cut"})
      : timeline && effectClip && effectDraft && (sidePanel === "effects" || sidePanel === "cut")
      ? setClipEffects(timeline,effectClip.id,effectDraft) : timeline;
    if (!base || !motionDraft) return base;
    const list = base.settings.motionItems ?? [];
    if (!list.some((m) => m.id === motionDraft.id)) return base;
    return {
      ...base,
      settings: {
        ...base.settings,
        motionItems: list.map((m) => (m.id === motionDraft.id ? motionDraft : m))
      }
    };
  }, [timeline,effectClip,effectDraft,sidePanel,captionPreview,compareClip,takePreview,motionDraft]);

  function handleAddMotionCallout(startTime = currentTime) {
    if (!timeline || isAgentExecuting) return;
    try {
      const seqDur = getTimelineDuration(timeline);
      const maxEnd = seqDur > 0 ? seqDur : 12;
      const duration = Math.min(2.4, Math.max(0.4, maxEnd));
      const start = Math.max(0, Math.min(Math.max(0, maxEnd - duration), startTime));
      const next = addMotionItem(timeline, {
        start,
        duration,
        text: "Key idea callout"
      });
      const added = next.settings.motionItems?.[next.settings.motionItems.length - 1];
      setIsPlaying(false);
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      if (added) {
        setSelectedClipId(null);
        setSelectedMotionId(added.id);
        setSidePanel("graphics");
        setIsAgentOpen(true);
        handleSeek(added.start + Math.min(0.4, added.duration * 0.25));
      }
      setNoticeMessage(null);
    } catch (err: unknown) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not add callout.");
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }

  function handleCommitMotionTiming(motionId: string, start: number, duration: number) {
    if (!timeline || isAgentExecuting) return;
    try {
      const next = updateMotionItem(timeline, motionId, { start, duration });
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      setNoticeMessage(null);
    } catch (err: unknown) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not adjust callout timing.");
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }

  function handleCommitMotionUpdate(motionId: string, patch: UpdateMotionItemPatch) {
    if (!timeline || isAgentExecuting) return;
    try {
      const next = updateMotionItem(timeline, motionId, patch);
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      setNoticeMessage(null);
    } catch (err: unknown) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not update callout.");
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }

  function handleDuplicateMotion(motionId: string) {
    if (!timeline || isAgentExecuting) return;
    const item = timeline.settings.motionItems?.find((m) => m.id === motionId);
    if (!item) return;
    try {
      const seqDur = getTimelineDuration(timeline);
      const maxEnd = seqDur > 0 ? seqDur : 60;
      const start = Math.max(0, Math.min(Math.max(0, maxEnd - item.duration), item.start + 0.35));
      const baseText = item.text.slice(0, Math.max(1, MAX_MOTION_TEXT_LENGTH - 7)).trim();
      const next = addMotionItem(timeline, {
        kind: item.kind,
        preset: item.preset,
        start,
        duration: item.duration,
        text: baseText + " (copy)",
        position: { ...item.position },
        style: { ...item.style },
        animation: { ...item.animation }
      });
      const added = next.settings.motionItems?.[next.settings.motionItems.length - 1];
      setIsPlaying(false);
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      if (added) {
        setSelectedClipId(null);
        setSelectedMotionId(added.id);
      }
    } catch (err: unknown) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not duplicate callout.");
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }

  function handleRemoveMotion(motionId: string) {
    if (!timeline || isAgentExecuting) return;
    try {
      const next = removeMotionItem(timeline, motionId);
      setIsPlaying(false);
      historyRef.current.push(next);
      updateHistoryFlags();
      persistTimeline(next);
      if (selectedMotionId === motionId) {
        setSelectedMotionId(null);
      }
    } catch (err: unknown) {
      setNoticeMessage(err instanceof Error ? err.message : "Could not remove callout.");
      setTimeout(() => setNoticeMessage(null), 3500);
    }
  }
  function commitClipEffects(values:ClipEffects) {
    if (!timeline || !effectClip || isAgentExecuting) return;
    const next = setClipEffects(timeline,effectClip.id,values);
    historyRef.current.push(next);
    updateHistoryFlags();
    persistTimeline(next);
    setEffectDraft(null);
  }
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
  function placeMusic() {
    if (!timeline || !selectedSource?.audioCodec || isAgentExecuting) return;
    const remaining=getTimelineDuration(timeline)-currentTime;
    if (remaining<=0) {setNoticeMessage("Place the playhead inside the sequence to add music.");return;}
    try {
      const id=crypto.randomUUID();
      const next=addMusicBed(timeline,{id,assetId:selectedSource.id,sourceStart:0,
        sourceEnd:Math.min(remaining,selectedSource.duration),timelineStart:currentTime,name:selectedSource.originalName},{assets:mediaAssets});
      historyRef.current.push(next);updateHistoryFlags();persistTimeline(next);setSelectedClipId(id);setSidePanel("audio");
    } catch (err) {setNoticeMessage(err instanceof Error ? err.message : "Could not place music.");}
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
  return activeDraft && showDraftStage && timeline ? (
    <DraftReviewStage
      projectId={projectId}
      draft={activeDraft}
      liveTimeline={timeline}
      mediaAssets={mediaAssets}
      onDraftUpdated={(d) => setActiveDraft(d)}
      onBeforeApprove={handleBeforeApprove}
      onApproveError={() => setIsAgentExecuting(false)}
      onApproved={async (res) => {
        await handleApplyAgentExecution(res);
        setShowDraftStage(false);
        setActiveDraft(null);
      }}
      onExitToTimeline={() => setShowDraftStage(false)}
    />
  ) : (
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
          {visibleAssets.map(asset => <button key={asset.id} className="source-row" aria-pressed={asset.id === selectedAssetId} onClick={() => { lastSoughtAsset.current = asset.id; setSelectedClipId(null);onSelectAsset(asset); setIsAgentOpen(true); setSidePanel("source"); }}>
            <span className="source-frame" aria-hidden="true">▷</span>
            <span><strong>{asset.originalName}</strong><small>{asset.role === "reference" ? "Style reference (analysis only)" : asset.role === "soundtrack" ? "Soundtrack" : asset.role === "cutaway" ? "Cutaway" : asset.videoCodec ? `${asset.width} × ${asset.height}` : "Audio"} · {formatTimeCode(asset.duration)}</small></span>
          </button>)}
        </div>
        </>}
      </aside>
      <section className="monitor-dock" aria-label="Program monitor">
        <header className="dock-heading"><h2>Program monitor</h2>
          <div>{firstCutJob && !["ready_for_review", "failed", "canceled"].includes(firstCutJob.stage) && (
            <span role="status" style={{ fontSize: "0.75rem", color: "#fde68a", display: "inline-flex", alignItems: "center", gap: "0.4rem", marginRight: "0.4rem", flexWrap: "wrap" }}>
              <span>First cut: {firstCutJob.stage==="planning_story" && firstCutJob.preferences?.autoStock ? "planning story and finding B-roll" : firstCutJob.stage.replace(/_/g, " ")} ({firstCutJob.progress}%)</span>
              {firstCutJob.stepStatuses && firstCutJob.stepStatuses.length > 0 && (
                <span style={{ fontSize: "0.68rem", color: "#cbd5e1", display: "inline-flex", gap: "0.3rem", flexWrap: "wrap" }}>
                  {firstCutJob.stepStatuses.filter((s) => s.status !== "pending").slice(-3).map((s) => (
                    <span key={s.key} title={s.detail || s.label}>
                      [{s.status === "completed" ? "✓" : s.status === "warning" ? "!" : s.status === "failed" ? "✕" : s.status === "skipped" ? "–" : "…"} {s.label}]
                    </span>
                  ))}
                </span>
              )}
              <button type="button" className="btn btn-secondary btn-sm" style={{ padding: "1px 6px", fontSize: "0.68rem" }} onClick={() => void cancelFirstCutJobApi(projectId, firstCutJob.id).then(setFirstCutJob).catch(() => {})}>Cancel</button>
            </span>
          )}{firstCutJob?.stage === "failed" && (
            <span role="alert" style={{ fontSize: "0.74rem", color: "#fca5a5", marginRight: "0.4rem" }}>{firstCutJob.error || firstCutJob.detail}</span>
          )}{firstCutJob?.baseRevisionChanged && (
            <span role="status" style={{ fontSize: "0.72rem", color: "#fde68a", marginRight: "0.4rem" }}>Timeline edited during first-cut generation; review diff before approving.</span>
          )}{activeDraft && timeline && <Button variant="outline" size="sm" onClick={() => setShowDraftStage(true)}>✦ Audition draft ({activeDraft.activeVariant})</Button>}<Button ref={sidebarToggle} variant="outline" size="sm" aria-controls="editing-sidebar" aria-expanded={isAgentOpen} onClick={() => isAgentOpen ? closeTools() : setIsAgentOpen(true)}><PanelRight size={14}/>{isAgentOpen ? "Hide sidebar" : "Show sidebar"}</Button>
          <Button size="sm" disabled={!timeline} onClick={() => setIsExportModalOpen(true)}><Download size={14}/>Export MP4</Button></div>
        </header>
        {timeline ? (<TimelinePreview
        projectId={projectId}
        timeline={previewTimeline}
        currentTime={currentTime}
        totalDuration={timelineDuration}
        isPlaying={isPlaying}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        mediaAssets={mediaAssets}
        frameRate={frameRate}
        selectedMotionId={selectedMotionId}
      />

) : <div className="empty-monitor"><span className="monitor-frame" aria-hidden="true">▷</span>
          <strong>{isLoading ? "Loading sequence…" : "No footage in sequence"}</strong><small>Import a source clip to preview your edit.</small></div>}
      </section>
      <aside id="editing-sidebar" className="agent-dock" hidden={!isAgentOpen} aria-label="Editing sidebar"
        onKeyDown={e=>{if(e.key==="Escape" && !e.defaultPrevented){e.stopPropagation();closeTools();}}}>
        <div className="inspector-shell">
          <header className="inspector-heading">
            <ToolPicker value={sidePanel} onChange={setSidePanel}/>
            <Button variant="ghost" size="icon" aria-label="Close editing sidebar" onClick={closeTools}><X size={15}/></Button>
          </header>
          <div ref={toolsBody} className="inspector-body" data-tool={sidePanel}>
        {sidePanel==="graphics" && (timeline ? <MotionInspector
          timeline={timeline}
          sequenceDuration={timelineDuration}
          playhead={currentTime}
          selectedMotionId={selectedMotionId}
          locked={isAgentExecuting}
          onSelect={(id) => {
            setSelectedMotionId(id);
            if (id) setSelectedClipId(null);
          }}
          onSeek={handleSeek}
          onReplay={(item) => {
            setMotionDraft(item);
            handleSeek(Math.max(0, item.start - 0.1));
            setCaptionStop(item.start + item.duration + 0.05);
            setIsPlaying(true);
          }}
          onAddCallout={handleAddMotionCallout}
          onDuplicate={handleDuplicateMotion}
          onRemove={handleRemoveMotion}
          onCommitUpdate={handleCommitMotionUpdate}
          onDraftChange={setMotionDraft}
        /> : <p className="source-inspector">Import footage to add motion graphics.</p>)}
        {sidePanel==="generate" && (timeline ? <GenerateBroll timeline={timeline} key={projectId} assets={mediaAssets} projectId={projectId} start={currentTime} revision={timeline.revision ?? 1}
          available={findActiveVideoClipAtTime({...timeline,tracks:timeline.tracks.filter(t=>!t.role)},currentTime)?.timeRemainingInClip ?? 0}
          aspect={timeline.settings.width===timeline.settings.height && timeline.settings.width ? "1:1" : (timeline.settings.height ?? 1080)>(timeline.settings.width ?? 1920) ? "9:16":"16:9"}
          locked={isAgentExecuting || saveStatus==="saving"} onAsset={onGeneratedAsset} onPlace={(asset,start,duration,preview,replace)=>{
            const shot=findActiveVideoClipAtTime({...timeline,tracks:timeline.tracks.filter(t=>!t.role)},start);
            if(!shot)return "Place the playhead inside a video shot.";
            const end=Math.min(duration,asset.duration,shot.timeRemainingInClip);
            const id=crypto.randomUUID();
            try{
              const base=replace?deleteClip(timeline,replace,{assets:mediaAssets}):timeline;
              const next=addBrollOverlay(base,{id,assetId:asset.id,timelineStart:start,sourceStart:0,sourceEnd:end,name:asset.originalName},
                {assets:mediaAssets.some(a=>a.id===asset.id)?mediaAssets:[...mediaAssets,asset]});
              handleSeek(start);
              if(preview){setTakePreview(next);setCaptionStop(start+end);setIsPlaying(true);return "Previewing the cutaway over the original dialogue.";}
              setTakePreview(undefined);setIsPlaying(false);setCaptionStop(undefined);
              historyRef.current.push(next);updateHistoryFlags();persistTimeline(next);setSelectedClipId(id);
              return "Added to the B-roll track.";
            }catch(e){return e instanceof Error ? e.message : "Could not place this shot.";}
          }}/> : <p className="source-inspector">Add footage to create a sequence first.</p>)}
        {sidePanel === "audio" && (timeline ? <>
          <AudioMixer key={JSON.stringify(timeline.settings.audioMix ?? null)} projectId={projectId}
            timeline={timeline} assets={mediaAssets} locked={isAgentExecuting} onSave={audioMix=>updateSettings({audioMix})}/>
          <BeatInspector
            projectId={projectId}
            timeline={timeline}
            assets={mediaAssets}
            locked={isAgentExecuting}
            beatMap={beatMap}
            showBeatMarkers={showBeatMarkers}
            snapToBeats={snapToBeats}
            projectedCount={projectedBeats.length}
            onBeatMapLoaded={setBeatMap}
            onToggleShowMarkers={setShowBeatMarkers}
            onToggleSnapToBeats={setSnapToBeats}
            onBeforeApplyBeatProposal={handleBeforeApprove}
            onBeatApplyError={() => setIsAgentExecuting(false)}
            onApplyBeatTimeline={handleApplyApprovedBeatTimeline}
            onSeek={handleSeek}
          />
        </> : <p className="source-inspector">Add video to start a sequence.</p>)}
        {sidePanel === "source" && <section className="source-inspector" aria-label="Source tools">
          {selectedSource ? <>
            <header className="source-identity">
              <h3>{selectedSource.originalName}</h3>
              <p>{[selectedSource.videoCodec?.toUpperCase(), selectedSource.width && selectedSource.height
                ? `${selectedSource.width} × ${selectedSource.height}` : null,
                selectedSource.videoCodec && selectedSource.frameRate && `${selectedSource.frameRate} fps`].filter(Boolean).join(" · ")}</p>
            </header>
            <h4>Timeline placement</h4>
            <div className="source-placement">
              <button disabled={!timeline || !selectedSource.videoCodec || isAgentExecuting} onClick={() => appendSource()}>
                <i aria-hidden="true" className="placement-glyph append"/><span>Append to timeline</span><small>End</small>
              </button>
              <button disabled={!timeline || !selectedSource.videoCodec || isAgentExecuting} onClick={() => appendSource(undefined, true)}
                title="Insert the source and shift later clips">
                <i aria-hidden="true" className="placement-glyph insert"/><span>Insert shot</span><small>Playhead</small>
              </button>
              <button disabled={!timeline || !selectedSource.videoCodec || isAgentExecuting} onClick={coverWithBroll}
                title="Cover the picture and retain the original dialogue">
                <i aria-hidden="true" className="placement-glyph overlay"/><span>Add B-roll</span><small>Playhead</small>
              </button>
              <button disabled={!timeline || !selectedSource.audioCodec || isAgentExecuting} onClick={placeMusic}>
                <i className="placement-glyph overlay" aria-hidden="true"/><span>Add music bed</span><small>Playhead</small>
              </button>
            </div>
            {timeline && <button className="inspector-link" onClick={()=>setSidePanel("generate")}>Generate B-roll</button>}
            {timeline && <button className="inspector-link" onClick={()=>setSidePanel("captions")}>Caption studio <span aria-hidden="true">→</span></button>}
            <SourceAnalysis key={selectedSource.id} projectId={projectId} assetId={selectedSource.id}
              canAppend={!!timeline && !isAgentExecuting} onAppend={appendSource}
              onJump={(sourceTime) => {
                if (!timeline) return;
                const matching = timeline.tracks.flatMap((t) => t.clips).find(
                  (c) => c.assetId === selectedSource.id && sourceTime >= c.sourceStart && sourceTime <= c.sourceEnd
                );
                if (matching) {
                  handleSeek(matching.timelineStart + (sourceTime - matching.sourceStart));
                }
              }}
              onApplyStyle={(stylePatch) => {
                if (!timeline || isAgentExecuting) return;
                updateSettings({
                  floatingCaptions: true,
                  captionStyle: { ...timeline.settings.captionStyle, ...stylePatch }
                });
              }}
              onRemoveTake={(start,end)=>{
                if(!timeline || isAgentExecuting)throw Error("Wait for the editor to finish.");
                const next=removeSourceTake(timeline,selectedSource.id,start,end);
                setIsPlaying(false);historyRef.current.push(next);updateHistoryFlags();persistTimeline(next);
                setSelectedClipId(null);handleSeek(Math.min(currentTime,getTimelineDuration(next)));
              }}/>
          </> : <p>Select a clip in the media bin to edit or analyze it.</p>}
        </section>}
            {sidePanel==="captions" && (timeline && captionSource ? <CaptionEditor key={captionSource.id} projectId={projectId} assetId={captionSource.id}
              duration={captionSource.duration} playhead={currentTime} sequenceDuration={timelineDuration} settings={timeline.settings} locked={isAgentExecuting} onSave={updateSettings} selectedCue={captionSelection?.assetId===captionSource.id ? captionSelection.segmentId : undefined}
              onCueSelect={segmentId=>setCaptionSelection({assetId:captionSource.id,segmentId})} onEndPreview={()=>setCaptionPreview(undefined)}
              onPreview={(settings,start,end)=>{
                const range=settings.captionStyleRanges?.at(-1);
                if(range){setCaptionPreview(settings);handleSeek(range.start);setCaptionStop(range.end);setIsPlaying(true);return true;}
                const tracks=timeline.tracks.filter(t=>t.enabled && !t.role && t.clips.length);
                const dialogue=tracks.some(t=>t.type==="audio")?"audio":"video";
                const visible=tracks.filter(t=>t.type===dialogue).flatMap(t=>t.clips)
                  .filter(c=>c.assetId===captionSource.id && c.sourceStart<end && c.sourceEnd>start);
                const clip=visible.find(c=>currentTime>=c.timelineStart && currentTime<c.timelineStart+c.sourceEnd-c.sourceStart) ?? visible[0];
                if (!clip) return false;
                setCaptionPreview(settings);
                handleSeek(clip.timelineStart+Math.max(start,clip.sourceStart)-clip.sourceStart);
                setCaptionStop(clip.timelineStart+Math.min(end,clip.sourceEnd)-clip.sourceStart);setIsPlaying(true);
                return true;
              }}/> : <p className="source-inspector">Select a dialogue source to style its captions.</p>)}
        {(sidePanel === "effects" || sidePanel === "cut") && <>
          <section className="clip-effects" aria-label="Clip effects">
            {effectClip ? <>
              <p title={effectClip.name}>{effectClip.name || assetNames[effectClip.assetId]}</p>
              {sidePanel==="effects" && <>
                <div className="effect-presets" role="group" aria-label="Clip effect presets">
                  {([["Push-in","zoom",.6],["Pull-out","zoom",-.6],["Monochrome","monochrome",1],["Warmth","warmth",.5],["Vignette","vignette",.55]] as const).map(([name,key,value])=>
                    <button key={name} type="button" disabled={isAgentExecuting} aria-pressed={effectValues[key]===value}
                      onClick={()=>commitClipEffects({...effectValues,[key]:value})}>{name}</button>)}
                </div>
                <details className="effect-tuning"><summary>Adjust intensity and fades</summary>
              {(["monochrome","warmth","contrast","vignette","zoom","fadeIn","fadeOut"] as const).map(key => {
                const values = effectDraft ?? effectClip.effects ?? neutralClipEffects;
                const color = !key.startsWith("fade");
                const label = key==="zoom" ? "Pull out / push in" : key==="vignette" ? "Vignette" : key==="warmth" ? "Warmth" : key==="contrast" ? "Contrast" : color ? "Black & white strength" : key === "fadeIn" ? "Fade from black" : "Fade to black";
                return <label key={key}><span>{label}</span><output>{color ? Math.round((values[key] ?? 0)*100)+"%" : (values[key] ?? 0).toFixed(2)+" s"}</output>
                  <input type="range" aria-label={label} min={key==="zoom"?-1:0} max={color ? 1 : Math.min(10,effectClip.sourceEnd-effectClip.sourceStart)}
                    step={color ? 0.01 : 0.05} value={values[key] ?? 0} disabled={isAgentExecuting}
                    onChange={event=>setEffectDraft({...values,[key]:Number(event.target.value)})}/>
                </label>;
              })}</details></>}
              {sidePanel==="cut" && (!previousShot || selectedClipInfo?.track.role) && <p>Select a cut between adjacent base-video clips.</p>}
              {sidePanel==="cut" && !selectedClipInfo?.track.role && previousShot && <fieldset disabled={isAgentExecuting}>
                <legend>Incoming cut</legend>
                <label>Transition<select value={effectValues.transition ?? "cut"} onChange={e=>setEffectDraft({...effectValues,transition:e.target.value as CutTransition})}>
                  {Object.entries(transitions).map(([kind,name])=><option key={kind} value={kind} disabled={kind!=="cut" && !cutDuration(previousShot,effectClip,kind as CutTransition)}>{name}</option>)}
                </select></label>
                {effectValues.transition && effectValues.transition!=="cut" && <label>Duration · {Math.min(effectValues.transitionSeconds ?? .4,transitionLimit).toFixed(2)} s
                  <input type="range" min={0} max={transitionLimit} step=".01" value={Math.min(effectValues.transitionSeconds ?? .4,transitionLimit)} onChange={e=>setEffectDraft({...effectValues,transitionSeconds:Number(e.target.value)})}/>
                </label>}
                {transitionLimit>0 && <button type="button" aria-pressed={loopCut && isPlaying} onClick={()=>{
                  const play=!(loopCut && isPlaying);
                  setLoopCut(play);setIsPlaying(play);
                  if(play)handleSeek(Math.max(0,effectClip.timelineStart-(effectValues.transitionSeconds ?? .4)-.4));
                }}>{loopCut && isPlaying?"Stop cut preview":"Loop cut preview"}</button>}
                <small>Dissolves, wipes and slides use footage before this clip's in-point. Available: {cutDuration(previousShot,effectClip,"dissolve").toFixed(2)} s.</small>
              </fieldset>}
              <button type="button" onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setCompareClip(true);}}
                onPointerUp={()=>setCompareClip(false)} onLostPointerCapture={()=>setCompareClip(false)} onBlur={()=>setCompareClip(false)}
                onKeyDown={e=>{if(e.key===" " || e.key==="Enter"){e.preventDefault();setCompareClip(true);}}}
                onKeyUp={()=>setCompareClip(false)}>Hold for original</button>
              <div><button onClick={()=>effectDraft && commitClipEffects(effectDraft)} disabled={!effectDraft || isAgentExecuting}>Apply to clip</button>
                <button disabled={!effectDraft} onClick={()=>setEffectDraft(null)}>Discard</button></div>
            </> : <p>Select a video clip on the timeline.</p>}
          </section>
          {sidePanel==="effects" && <details className="sequence-library"><summary>Sequence effects</summary><EffectLibrary settings={timeline?.settings} locked={isAgentExecuting} onChange={updateSettings}/></details>}
        </>}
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

            {(timeline.settings.height??0)>(timeline.settings.width??0) && <label>Portrait framing
              <select disabled={isAgentExecuting} value={timeline.settings.cropXOffset??"fit"} onChange={e=>updateSettings({cropXOffset:e.target.value==="fit"?undefined:Number(e.target.value)})}>
                <option value="fit">Fit full source</option>
                <option value="-0.25">Fill · left</option>
                <option value="0">Fill · center</option>
                <option value="0.25">Fill · right</option>
              </select>
            </label>}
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
          sourceId:captionSource?.id, captionSegmentId:captionSelection?.assetId===captionSource?.id ? captionSelection?.segmentId : undefined, clipId:selectedClipId ?? undefined, selectedMotionId:selectedMotionId ?? undefined, visibleSourceIds:visibleAssets.slice(0,32).map(asset=>asset.id)}} projectId={projectId} timeline={timeline} mediaAssets={mediaAssets}
          initialPrompt={pendingInitialPrompt} onInitialPromptConsumed={() => setPendingInitialPrompt(undefined)}
          onApplyExecution={handleApplyAgentExecution} onRefreshTimeline={loadTimeline} onBeforeApprove={handleBeforeApprove}
          onSelectShort={(short) => { void handleSwitchSequence(short); }} onShortsChanged={setShorts}
          onExecutionStateChange={setIsAgentExecuting} onClose={closeTools} /></div>
          </div>
        </div>
      </aside>
      {timeline ? <div className="timeline-editor-wrapper sequence-dock">
        <div className="sequence-switcher-bar" role="tablist" aria-label="Project sequences" style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.35rem 0.75rem", borderBottom: "1px solid rgba(255,255,255,0.08)", flexWrap: "wrap", fontSize: "0.8rem" }}>
          <button
            type="button"
            role="tab"
            aria-selected={!activeShortId}
            className={`btn btn-sm ${!activeShortId ? "btn-primary" : "btn-secondary"}`}
            disabled={isAgentExecuting}
            onClick={() => void handleSwitchSequence(null)}
          >
            Master ({(() => {
              const { width = 1920, height = 1080 } = masterTimelineRef.current?.settings ?? timeline.settings;
              return width === height ? "1:1" : height > width ? "9:16" : "16:9";
            })()})
          </button>
          {shorts.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={activeShortId === s.id}
              className={`btn btn-sm ${activeShortId === s.id ? "btn-primary" : "btn-secondary"}`}
              disabled={isAgentExecuting}
              title={s.reason}
              onClick={() => void handleSwitchSequence(s)}
            >
              Short #{s.index} (9:16)
            </button>
          ))}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={generatingShorts || isAgentExecuting || Boolean(activeShortId)}
            onClick={() => void handleGenerateMasterShorts()}
            style={{ marginLeft: "auto" }}
            title={activeShortId ? "Switch to Master to regenerate Shorts" : "Derive up to 3 editable portrait Shorts from edited master"}
          >
            {generatingShorts ? "Deriving Shorts…" : shorts.length ? "↻ Regenerate Shorts" : "＋ 3 Shorts from Master"}
          </button>
        </div>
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
          visiblePixels={visiblePixels}
          beatMarkers={showBeatMarkers ? projectedBeats : []}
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
              <MotionLane
                items={(previewTimeline ?? timeline).settings.motionItems ?? []}
                pps={pps}
                timelineWidth={timelineWidth}
                timelineDuration={timelineDuration}
                currentTime={currentTime}
                snapPoints={[
                  ...timeline.tracks.flatMap((t) =>
                    t.clips.flatMap((c) => [c.timelineStart, c.timelineStart + (c.sourceEnd - c.sourceStart)])
                  ),
                  ...(snapToBeats ? projectedBeats.map((b) => b.timelineTime) : [])
                ]}
                visiblePixels={visiblePixels}
                selectedMotionId={selectedMotionId}
                locked={isAgentExecuting}
                onSelect={handleSelectMotion}
                onSeek={handleSeek}
                onAddCallout={() => handleAddMotionCallout(currentTime)}
                onDraftChange={setMotionDraft}
                onCommitTiming={handleCommitMotionTiming}
              />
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
                    onCut={isAgentExecuting ? undefined : (clip,duration)=>{
                      handleSelectClip(clip.id);setIsAgentOpen(true);setSidePanel("cut");
                      if(duration!==undefined){
                        const updated=setClipEffects(timeline,clip.id,{transitionSeconds:duration});
                        historyRef.current.push(updated);updateHistoryFlags();persistTimeline(updated);
                      }
                    }}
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
      {!error && !isLoading && mediaAssets.some(a=>a.videoCodec) && <button onClick={() => handleInitializeTimeline(mediaAssets)}>Assemble timeline</button>}
    </section>}

    {/* Export to MP4 Modal */}
    {isExportModalOpen && (() => {
      const currentShort = shorts.find((s) => s.id === activeShortId);
      return (
        <TimelineExportModal
          key={`${projectId}-${currentShort?.id ?? "master"}`}
          projectId={projectId}
          isOpen={isExportModalOpen}
          onClose={() => setIsExportModalOpen(false)}
          timeline={timeline}
          shortId={currentShort?.id}
          shortTitle={currentShort ? `Short #${currentShort.index}: ${currentShort.title}` : undefined}
        />
      );
    })()}
  </div>
);
};
