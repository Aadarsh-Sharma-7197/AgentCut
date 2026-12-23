import React, { useEffect, useMemo, useRef, useState } from "react";
import type { MediaAsset, MediaAssetRole } from "@agentcut/shared";
import { Plus, Upload, X, RotateCcw, Sparkles } from "lucide-react";
import { createProjectApi } from "../api/projects";
import { uploadMediaAsset } from "../api/media";
import { Button } from "./ui/controls";

export interface ComposerBriefSeed {
  projectId: string;
  brief: string;
  format: "9:16" | "16:9" | "1:1";
  targetDurationSeconds?: number;
  autoStock?: boolean;
  semanticReview?: boolean;
  syncBeatsWithMusic?: boolean;
  assets: MediaAsset[];
  createdAt: string;
}

interface AttachedItem {
  localId: string;
  file: File;
  role: MediaAssetRole;
  previewUrl?: string;
  status: "queued" | "uploading" | "done" | "error" | "canceled";
  progressText: string;
  error?: string;
  asset?: MediaAsset;
  abortController?: AbortController;
  cancelRemote?: () => Promise<void>;
}

interface RecoveryDraft {
  projectId?: string;
  brief: string;
  formatSetting: "auto" | "9:16" | "16:9" | "1:1";
  durationSetting: "auto" | "20-45" | "custom";
  customDuration: string;
  autoStock?: boolean;
  semanticReview?: boolean;
  syncBeatsWithMusic?: boolean;
  pendingFiles: Array<{ name: string; size: number; role: MediaAssetRole }>;
}

const COMPOSER_STORAGE_KEY = "agentcut:composer-session:v1";
const INITIAL_BRIEF_KEY_PREFIX = "agentcut:initial-brief:";

const SUPPORTED_EXT_RE = /\.(mp4|mov|mkv|webm|avi|m4v|mp3|wav|m4a|aac|ogg|flac|png|jpg|jpeg|gif)$/i;
const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;
const IMAGE_EXT_RE = /\.(png|jpg|jpeg|gif)$/i;

export function inferFormatFromPrompt(prompt: string): "9:16" | "16:9" | "1:1" {
  if (/\b(reel|reels|short|shorts|tiktok|vertical|9\s*:\s*16|portrait)\b/i.test(prompt)) {
    return "9:16";
  }
  if (/\b(square|1\s*:\s*1)\b/i.test(prompt)) {
    return "1:1";
  }
  return "16:9";
}

export function inferRoleFromFileName(name: string): MediaAssetRole {
  if (AUDIO_EXT_RE.test(name)) return "soundtrack";
  if (IMAGE_EXT_RE.test(name)) return "cutaway";
  return "main";
}

export function saveInitialProjectBrief(seed: ComposerBriefSeed): void {
  try {
    sessionStorage.setItem(`${INITIAL_BRIEF_KEY_PREFIX}${seed.projectId}`, JSON.stringify(seed));
  } catch {}
}

export function consumeInitialProjectBrief(projectId: string): ComposerBriefSeed | null {
  try {
    const raw = sessionStorage.getItem(`${INITIAL_BRIEF_KEY_PREFIX}${projectId}`);
    if (!raw) return null;
    sessionStorage.removeItem(`${INITIAL_BRIEF_KEY_PREFIX}${projectId}`);
    return JSON.parse(raw) as ComposerBriefSeed;
  } catch {
    return null;
  }
}

interface StudioComposerProps {
  onProjectCreatedAndReady: (projectId: string) => void;
  onManualProjectClick: () => void;
}

export const StudioComposer: React.FC<StudioComposerProps> = ({
  onProjectCreatedAndReady,
  onManualProjectClick
}) => {
  const [brief, setBrief] = useState("");
  const [briefFocused, setBriefFocused] = useState(false);
  const [items, setItems] = useState<AttachedItem[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [formatSetting, setFormatSetting] = useState<"auto" | "9:16" | "16:9" | "1:1">("auto");
  const [durationSetting, setDurationSetting] = useState<"auto" | "20-45" | "custom">("auto");
  const [customDuration, setCustomDuration] = useState("30");
  const [semanticReview,setSemanticReview] = useState(false);
  const [autoStock,setAutoStock] = useState(false);
  const [syncBeatsWithMusic, setSyncBeatsWithMusic] = useState(false);
  const [phaseMessage, setPhaseMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [recoveryDraft, setRecoveryDraft] = useState<RecoveryDraft | null>(null);

  const filePickerRef = useRef<HTMLInputElement>(null);
  const pendingRoleRef = useRef<MediaAssetRole>("main");
  const createdProjectIdRef = useRef<string | null>(null);
  const menuWrapperRef = useRef<HTMLDivElement>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    try {
      const raw = localStorage.getItem(COMPOSER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as RecoveryDraft;
        if (parsed && (parsed.brief || parsed.pendingFiles?.length)) {
          setRecoveryDraft(parsed);
          if (parsed.brief) setBrief(parsed.brief);
          if (parsed.formatSetting) setFormatSetting(parsed.formatSetting);
          if (parsed.durationSetting) setDurationSetting(parsed.durationSetting);
          if (parsed.customDuration) setCustomDuration(parsed.customDuration);
          if (typeof parsed.syncBeatsWithMusic === "boolean") setSyncBeatsWithMusic(parsed.syncBeatsWithMusic);
          if (parsed.projectId) createdProjectIdRef.current = parsed.projectId;
        }
      }
    } catch {}

    return () => {
      for (const u of previewUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      previewUrlsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuWrapperRef.current && !menuWrapperRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const persistRecovery = (nextItems: AttachedItem[], projectIdOverride?: string | null) => {
    try {
      const pending = nextItems
        .filter((i) => i.status !== "done" && i.status !== "canceled")
        .map((i) => ({ name: i.file.name, size: i.file.size, role: i.role }));
      const payload: RecoveryDraft = {
        projectId: projectIdOverride ?? createdProjectIdRef.current ?? undefined,
        brief,
        formatSetting,
        durationSetting,
        customDuration,
        autoStock, syncBeatsWithMusic,
        pendingFiles: pending
      };
      if (!payload.brief.trim() && pending.length === 0) {
        localStorage.removeItem(COMPOSER_STORAGE_KEY);
      } else {
        localStorage.setItem(COMPOSER_STORAGE_KEY, JSON.stringify(payload));
      }
    } catch {}
  };

  const inferredFormat = useMemo(() => inferFormatFromPrompt(brief), [brief]);
  const effectiveFormat = formatSetting === "auto" ? inferredFormat : formatSetting;

  const appendFiles = (fileList: FileList | File[], explicitRole?: MediaAssetRole) => {
    setErrorMessage("");
    setRecoveryDraft(null);
    const added: AttachedItem[] = [];
    const rejected: string[] = [];

    for (const file of Array.from(fileList)) {
      if (!SUPPORTED_EXT_RE.test(file.name)) {
        rejected.push(`${file.name} (unsupported file type)`);
        continue;
      }
      if (file.size <= 0) {
        rejected.push(`${file.name} (empty file)`);
        continue;
      }
      const role = explicitRole ?? inferRoleFromFileName(file.name);
      if (role === "soundtrack" && !AUDIO_EXT_RE.test(file.name) && file.type && !file.type.startsWith("audio/")) {
        rejected.push(`${file.name} (soundtrack attachments must be audio files)`);
        continue;
      }
      let previewUrl: string | undefined;
      if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        if (file.type.startsWith("image/") || file.type.startsWith("video/")) {
          previewUrl = URL.createObjectURL(file);
          previewUrlsRef.current.add(previewUrl);
        }
      }
      added.push({
        localId: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        role,
        previewUrl,
        status: "queued",
        progressText: "Ready to upload"
      });
    }

    if (rejected.length > 0) {
      setErrorMessage(`Unsupported attachment(s): ${rejected.join(", ")}. Supported: MP4, MOV, MKV, WebM, AVI, M4V, MP3, WAV, M4A, AAC, PNG, JPEG, GIF.`);
    }
    if (added.length > 0) {
      setItems((prev) => {
        const next = [...prev, ...added];
        persistRecovery(next);
        return next;
      });
    }
  };

  const openFilePickerForRole = (role: MediaAssetRole) => {
    pendingRoleRef.current = role;
    setMenuOpen(false);
    filePickerRef.current?.click();
  };

  const removeItem = (localId: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.localId === localId);
      if (target?.abortController) target.abortController.abort();
      if (target?.cancelRemote) void target.cancelRemote();
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      const next = prev.filter((i) => i.localId !== localId);
      persistRecovery(next);
      return next;
    });
  };

  const updateRole = (localId: string, nextRole: MediaAssetRole) => {
    setItems((prev) => {
      const target = prev.find((i) => i.localId === localId);
      if (target && nextRole === "soundtrack" && !AUDIO_EXT_RE.test(target.file.name) && target.file.type && !target.file.type.startsWith("audio/")) {
        setErrorMessage("A soundtrack attachment must be an audio file so it cannot replace dialogue.");
        return prev;
      }
      const next = prev.map((i) => (i.localId === localId ? { ...i, role: nextRole } : i));
      persistRecovery(next);
      return next;
    });
  };

  const uploadSingleItem = async (projectId: string, item: AttachedItem): Promise<MediaAsset | null> => {
    if (item.asset && item.status === "done") return item.asset;
    const controller = new AbortController();
    setItems((prev) =>
      prev.map((p) =>
        p.localId === item.localId
          ? { ...p, status: "uploading", error: undefined, abortController: controller, progressText: "Starting…" }
          : p
      )
    );
    try {
      const asset = await uploadMediaAsset(projectId, item.file, {
        role: item.role,
        signal: controller.signal,
        onSessionStarted: ({ cancelRemote }) => {
          setItems((prev) =>
            prev.map((p) => (p.localId === item.localId ? { ...p, cancelRemote } : p))
          );
        },
        onProgress: (msg) => {
          setItems((prev) =>
            prev.map((p) => (p.localId === item.localId ? { ...p, progressText: msg } : p))
          );
        }
      });
      setItems((prev) =>
        prev.map((p) =>
          p.localId === item.localId
            ? { ...p, status: "done", asset, progressText: "Uploaded", abortController: undefined }
            : p
        )
      );
      return asset;
    } catch (err) {
      const canceled = (err as Error)?.name === "AbortError";
      const msg = canceled ? "Upload canceled." : err instanceof Error ? err.message : "Upload failed.";
      setItems((prev) =>
        prev.map((p) =>
          p.localId === item.localId
            ? {
                ...p,
                status: canceled ? "canceled" : "error",
                error: msg,
                progressText: canceled ? "Canceled" : "Failed",
                abortController: undefined
              }
            : p
        )
      );
      return null;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const cleanBrief = brief.trim();
    const activeItems = items.filter((i) => i.status !== "canceled");
    if (activeItems.length === 0) {
      setErrorMessage("Attach at least one recording before creating your first cut.");
      return;
    }
    if (!activeItems.some((i) => i.role === "main" || (!AUDIO_EXT_RE.test(i.file.name) && i.role !== "reference"))) {
      setErrorMessage("Include at least one main recording (not only a style reference or soundtrack).");
      return;
    }
    if (!cleanBrief) {
      setErrorMessage("Describe the edit you want in the brief first.");
      return;
    }

    setSubmitting(true);
    setErrorMessage("");
    try {
      let projectId = createdProjectIdRef.current;
      if (!projectId) {
        setPhaseMessage("Creating studio project…");
        const autoTitle =
          cleanBrief.split(/\s+/).slice(0, 6).join(" ").slice(0, 48) || "Untitled Cut";
        const project = await createProjectApi(autoTitle);
        projectId = project.id;
        createdProjectIdRef.current = projectId;
      }
      persistRecovery(activeItems, projectId);

      setPhaseMessage("Uploading media to project storage…");
      const uploadedAssets: MediaAsset[] = [];
      for (const item of activeItems) {
        const asset = await uploadSingleItem(projectId, item);
        if (!asset) {
          throw new Error(`Upload did not complete for ${item.file.name}. Retry the failed file or remove it before continuing.`);
        }
        uploadedAssets.push(asset);
      }

      setPhaseMessage("Starting speech & scene indexing…");
      for (const asset of uploadedAssets) {
        if (asset.audioCodec && asset.role !== "reference") {
          void fetch(`/api/projects/${projectId}/media/${asset.id}/audio/extract?background=1`, { method: "POST" }).catch(() => {});
          if (asset.role === "main") {
            void fetch(`/api/projects/${projectId}/media/${asset.id}/transcription?background=1`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({})
            }).catch(() => {});
          }
        }
        if (asset.videoCodec) {
          void fetch(`/api/projects/${projectId}/media/${asset.id}/scenes?background=1`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({})
          }).catch(() => {});
        }
      }

      const targetSeconds =
        durationSetting === "custom"
          ? Math.max(5, Math.min(300, Number(customDuration) || 30))
          : durationSetting === "20-45"
            ? 30
            : undefined;

      saveInitialProjectBrief({
        projectId,
        brief: cleanBrief,
        format: effectiveFormat,
        targetDurationSeconds: targetSeconds,
        autoStock, semanticReview:autoStock && semanticReview, syncBeatsWithMusic,
        assets: uploadedAssets,
        createdAt: new Date().toISOString()
      });

      try {
        localStorage.removeItem(COMPOSER_STORAGE_KEY);
      } catch {}

      onProjectCreatedAndReady(projectId);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not prepare your first cut.");
      setPhaseMessage("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className={`studio-composer ${dragOver ? "composer-dragover" : ""}`}
      aria-label="Prompt-first video composer"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          appendFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="composer-head">
        <div>
          <span className="composer-kicker">Prompt-first cut</span>
          <h1 className="composer-heading">Describe the cut you want to see first.</h1>
        </div>
        <Button type="button" variant="outline" onClick={onManualProjectClick}>
          Empty manual project
        </Button>
      </div>

      {recoveryDraft && (
        <div className="composer-recovery" role="status">
          <span>
            Recovered your brief from before refresh
            {recoveryDraft.pendingFiles.length > 0
              ? ` (${recoveryDraft.pendingFiles.map((f) => f.name).join(", ")} need browser re-selection if still uploading).`
              : "."}
          </span>
          <div style={{ display: "flex", gap: "0.45rem" }}>
            {recoveryDraft.pendingFiles.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openFilePickerForRole(recoveryDraft.pendingFiles[0].role)}
              >
                Reselect files
              </Button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setRecoveryDraft(null);
                try { localStorage.removeItem(COMPOSER_STORAGE_KEY); } catch {}
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="composer-form">
        <label htmlFor="studio-brief-input" className="sr-only">
          Editing brief
        </label>
        <textarea
          id="studio-brief-input"
          className="composer-textarea"
          rows={3}
          value={brief}
          disabled={submitting}
          onFocus={() => setBriefFocused(true)}
          onBlur={() => setBriefFocused(false)}
          onChange={(e) => {
            setBrief(e.target.value);
            if (errorMessage) setErrorMessage("");
          }}
          placeholder={
            briefFocused || brief.length > 0
              ? ""
              : "e.g. Make a 30-second vertical Reel starting on the clearest payoff, tighten pauses, add cutaways over the demo, and highlight key phrases in yellow."
          }
        />

        <input
          ref={filePickerRef}
          type="file"
          multiple
          hidden
          accept=".mp4,.mov,.mkv,.webm,.avi,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac,.png,.jpg,.jpeg,.gif"
          onChange={(e) => {
            if (e.target.files?.length) {
              appendFiles(e.target.files, pendingRoleRef.current);
              e.target.value = "";
            }
          }}
        />

        <div className="composer-toolbar">
          <div className="attach-menu-wrap" ref={menuWrapperRef}>
            <Button
              type="button"
              variant="outline"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={submitting}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <Plus size={16} /> Attach media
            </Button>
            {menuOpen && (
              <div className="attach-menu" role="menu" aria-label="Choose attachment role">
                <button type="button" role="menuitem" onClick={() => openFilePickerForRole("main")}>
                  Main recording <small>Primary footage &amp; dialogue</small>
                </button>
                <button type="button" role="menuitem" onClick={() => openFilePickerForRole("cutaway")}>
                  Cutaway / photo <small>B-roll clips, stills, GIFs</small>
                </button>
                <button type="button" role="menuitem" onClick={() => openFilePickerForRole("soundtrack")}>
                  Soundtrack <small>Music track only (never dialogue)</small>
                </button>
                <button type="button" role="menuitem" onClick={() => openFilePickerForRole("reference")}>
                  Style reference <small>Pacing only — never exported</small>
                </button>
              </div>
            )}
          </div>

          <span className="composer-drop-hint">
            <Upload size={14} aria-hidden="true" /> or drop recordings, photos, audio, or a style reference
          </span>

          <Button type="submit" disabled={submitting} style={{ marginLeft: "auto" }}>
            <Sparkles size={15} /> {submitting ? phaseMessage || "Preparing first cut…" : "Create first cut"}
          </Button>
        </div>

        <div className="composer-advanced-row" aria-label="Output settings">
          <label>
            Format
            <select
              value={formatSetting}
              disabled={submitting}
              onChange={(e) => setFormatSetting(e.target.value as typeof formatSetting)}
            >
              <option value="auto">Auto ({inferredFormat} suggested)</option>
              <option value="9:16">9:16 Vertical (Shorts / Reel)</option>
              <option value="16:9">16:9 Landscape</option>
              <option value="1:1">1:1 Square</option>
            </select>
          </label>
          <label>
            Target duration
            <select
              value={durationSetting}
              disabled={submitting}
              onChange={(e) => setDurationSetting(e.target.value as typeof durationSetting)}
            >
              <option value="auto">Auto (match brief)</option>
              <option value="20-45">20–45s short cut</option>
              <option value="custom">Custom seconds</option>
            </select>
          </label>
          {durationSetting === "custom" && (
            <label>
              Seconds
              <input
                type="number"
                min={5}
                max={300}
                value={customDuration}
                disabled={submitting}
                onChange={(e) => setCustomDuration(e.target.value)}
                style={{ width: "4.5rem" }}
              />
            </label>
          )}
          <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={syncBeatsWithMusic}
              disabled={submitting}
              onChange={(e) => setSyncBeatsWithMusic(e.target.checked)}
              style={{ width: "auto" }}
            />
            Sync cuts to music beats (optional)
          </label>
          <label style={{display:"inline-flex",alignItems:"center",gap:6}}>
            <input type="checkbox" checked={autoStock} disabled={submitting}
              onChange={e=>setAutoStock(e.target.checked)} style={{width:"auto"}}/>
            Let the agent find B-roll
          </label>
          {autoStock && <label style={{display:"inline-flex",alignItems:"center",gap:6}}>
            <input type="checkbox" checked={semanticReview} disabled={submitting}
              onChange={e=>setSemanticReview(e.target.checked)} style={{width:"auto"}}/>
            Verify shots with Gemini (optional)
          </label>}
          {autoStock && semanticReview && <small>Shares stock thumbnails and topic labels with Gemini. API charges may apply. Local checks remain active if unavailable.</small>}
          <small>{autoStock ? "Search Commons with topic keywords only. Import up to three CC0 or public-domain shots for review." : "Project media only"}</small>
        </div>

        {items.length > 0 && (
          <ul className="attachment-tray" aria-label="Attached files">
            {items.map((item) => (
              <li key={item.localId} className={`attachment-chip attachment-${item.status}`}>
                <div className="attachment-thumb">
                  {item.previewUrl ? (
                    item.file.type.startsWith("image/") ? (
                      <img src={item.previewUrl} alt="" />
                    ) : (
                      <video src={item.previewUrl} muted playsInline />
                    )
                  ) : (
                    <span aria-hidden="true">{item.role === "soundtrack" ? "♫" : "▷"}</span>
                  )}
                </div>
                <div className="attachment-meta">
                  <strong title={item.file.name}>{item.file.name}</strong>
                  <small>
                    {(item.file.size / (1024 * 1024)).toFixed(1)} MB · {item.progressText}
                  </small>
                  {item.error && <span className="attachment-error">{item.error}</span>}
                </div>
                <select
                  aria-label={`Role for ${item.file.name}`}
                  value={item.role}
                  disabled={submitting && item.status === "uploading"}
                  onChange={(e) => updateRole(item.localId, e.target.value as MediaAssetRole)}
                >
                  <option value="main">Main</option>
                  <option value="cutaway">Cutaway / Photo</option>
                  <option value="soundtrack">Soundtrack</option>
                  <option value="reference">Reference (analysis only)</option>
                </select>
                {item.status === "error" && createdProjectIdRef.current && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => { setErrorMessage(""); void uploadSingleItem(createdProjectIdRef.current!, item); }}
                    title="Retry upload"
                  >
                    <RotateCcw size={13} /> Retry
                  </button>
                )}
                <button
                  type="button"
                  className="attachment-remove"
                  aria-label={`Remove ${item.file.name}`}
                  onClick={() => removeItem(item.localId)}
                >
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {errorMessage && (
          <div className="error-banner" role="alert" style={{ marginTop: "0.75rem" }}>
            <span>{errorMessage}</span>
          </div>
        )}
      </form>
    </section>
  );
};
