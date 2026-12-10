import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@agentcut/shared";
import { uploadMediaAsset } from "../../api/media";
import { formatTimeCode } from "../../utils/timelineCalculations";
import type { CutawayProps } from "./GenerateBroll";
import { CreateVisual } from "./CreateVisual";

interface Target {
  start: number;
  revision: number;
  duration: number;
  aspect: string;
}
interface Draft {
  description: string;
  seconds: number;
  assetId: string;
  target: Target | null;
}
const empty: Draft = { description: "", seconds: 5, assetId: "", target: null };
function restore(key: string): Draft {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) || "null");
    if (!draft || typeof draft.description !== "string" || typeof draft.assetId !== "string"
      || ![3, 5, 8].includes(draft.seconds)) return empty;
    const t = draft.target;
    if (t && (!Number.isFinite(t.start) || t.start < 0 || !Number.isFinite(t.revision)
      || !Number.isFinite(t.duration) || t.duration <= 0 || typeof t.aspect !== "string")) return empty;
    return draft;
  } catch { return empty; }
}

export function FlowCutaway({ projectId, start, revision, available, aspect, assets, locked, onPlace, onAsset }: CutawayProps & { assets: MediaAsset[] }) {
  const key = "agentcut:flow:" + projectId;
  const [draft, setDraft] = useState(() => restore(key));
  const [message, setMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const importing = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch { /* Still usable in memory. */ }
  }, [draft, key]);
  const current: Target | null = available > 0 ? { start, revision, aspect, duration: Math.min(available, draft.seconds) } : null;
  const target = draft.target || current;
  const stale = !!target && target.revision !== revision;
  const asset = assets.find(item => item.id === draft.assetId);
  const brief = [draft.description.trim(), target && `Compose for ${target.aspect}. Deliver one continuous shot usable for ${Number(target.duration.toFixed(2))} seconds. No titles or captions.`].filter(Boolean).join("\n");
  function pin() {
    if (!draft.target && current) setDraft(d => ({ ...d, target: current }));
  }
  async function copy() {
    pin();
    try {
      await navigator.clipboard.writeText(brief);
      setMessage("Shot prompt copied. Paste it into Flow.");
    } catch {
      promptField.current?.focus();
      promptField.current?.select();
      setMessage("Copy the selected prompt and paste it into Flow.");
    }
  }
  async function importFile(file?: File) {
    if (!file || importing.current || locked) return;
    if (!file.type.startsWith("video/") && !/\.(mp4|mov|webm|mkv|avi|m4v|png|jpe?g|gif)$/i.test(file.name)) {
      setMessage("Choose a video, PNG, JPEG or GIF."); return;
    }
    pin();
    importing.current = true;
    setUploading(true);
    setMessage("Importing " + file.name + "…");
    try {
      const item = await uploadMediaAsset(projectId, file, setMessage);
      onAsset(item);
      setDraft(d => ({ ...d, assetId: item.id }));
      setMessage("Clip added to project media.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not import this clip.");
    } finally {
      importing.current = false;
      setUploading(false);
    }
  }
  function place(preview: boolean) {
    if (!asset || !target || stale || locked) return;
    pin();
    setMessage(onPlace(asset, target.start, Math.min(asset.duration,target.duration), preview));
  }
  return <section className="broll-generator flow-cutaway">
    <h3>B-roll at the cut</h3>
    <p>{target ? `${draft.target ? "Pinned" : "Playhead"} · ${formatTimeCode(target.start)} · ${target.aspect}` : "Move the playhead onto a video clip to choose a cut."}</p>
    <label>Placement length<select disabled={!!draft.target} value={draft.seconds} onChange={e => setDraft({ ...draft, seconds: Number(e.target.value) })}>
      {[3,5,8].map(n => <option value={n} key={n}>{n} seconds</option>)}
    </select></label>
    {draft.target && <button disabled={locked || uploading} onClick={() => { setDraft({ ...draft, target: null }); setMessage(""); }}>Release cut and use playhead</button>}
    {stale && <small>The sequence changed. Choose the target again before placing this clip.</small>}
    <details><summary>Create a shot in Google Flow</summary>
      <label>Describe the shot<textarea rows={3} maxLength={2000} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder="Slow overhead shot of coffee blooming in a glass brewer"/></label>
      <label>Flow prompt<textarea ref={promptField} rows={3} readOnly value={brief}/></label>
      <button disabled={!draft.description.trim() || !target || stale} onClick={copy}>Copy shot prompt</button>
      <a href="https://labs.google/fx/tools/flow" target="_blank" rel="noopener noreferrer" onClick={pin}>Open Google Flow ↗</a>
      <small>Generate with your own Google account, then download the clip and import it below. Flow availability and credits depend on your account.</small>
    </details>
    <label>Project footage<select disabled={uploading} value={draft.assetId} onChange={e => { pin(); const assetId = e.target.value; setDraft(d => ({ ...d, assetId })); setMessage(""); }}>
      <option value="">Choose a clip</option>
      {assets.filter(a => a.width > 0 && a.duration > 0).map(a => <option key={a.id} value={a.id}>{a.originalName}</option>)}
    </select></label>
    <button className="cutaway-drop" disabled={uploading || locked} onClick={() => input.current?.click()} onDragOver={e => e.preventDefault()}
      onDrop={e => { e.preventDefault(); void importFile(e.dataTransfer.files[0]); }}>{uploading ? "Importing…" : "Add video, image or GIF"}</button>
    <input hidden ref={input} type="file" accept="video/*,.mkv,.mov,.png,.jpg,.jpeg,.gif" onChange={e => { void importFile(e.target.files?.[0]); e.target.value = ""; }}/>
    <small>Photos hold for eight seconds. GIFs loop for eight seconds. Trim either on the timeline.</small>
    <CreateVisual projectId={projectId} assets={assets} disabled={locked || uploading} onPrepare={pin} onUse={importFile}/>
    {asset && <div className="generated-take">
      <small>{asset.originalName}{target && ` · ${Number(Math.min(asset.duration,target.duration).toFixed(2))}s over original audio`}</small>
      <button disabled={locked || stale || !target || uploading} onClick={() => place(true)}>Preview in sequence</button>
      <button disabled={locked || stale || !target || uploading} onClick={() => place(false)}>Insert B-roll</button>
    </div>}
    <p role="status">{message}</p>
  </section>;
}
