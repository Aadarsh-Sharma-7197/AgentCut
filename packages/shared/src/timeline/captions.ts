import type { TranscriptSegment } from "../analysis/types.js";
import { validStylePatch } from "./caption-style.js";
import type { CaptionEdit } from "./types.js";

export function validCaptionEdit(edit: CaptionEdit): boolean {
  return !!edit && typeof edit.assetId === "string" && !!edit.assetId && Number.isInteger(edit.segmentId) &&
    edit.segmentId >= 0 && (edit.text === undefined || (typeof edit.text === "string" && !!edit.text.trim() && edit.text.length <= 2000)) &&
    (edit.start === undefined || (Number.isFinite(edit.start) && edit.start >= 0)) &&
    (edit.end === undefined || (Number.isFinite(edit.end) && edit.end > (edit.start ?? 0))) &&
    (edit.style === undefined || validStylePatch(edit.style)) &&
    (edit.speaker === undefined || (typeof edit.speaker==="string" && edit.speaker.length<=80)) &&
    (edit.speaker !== undefined || edit.style !== undefined || edit.start !== undefined || edit.end !== undefined || edit.text !== undefined);
}

export function withCaptionEdit(edits: CaptionEdit[] = [], edit: CaptionEdit): CaptionEdit[] {
  const previous = edits.find(e => e.assetId === edit.assetId && e.segmentId === edit.segmentId);
  const updated = {...previous, ...edit, ...(edit.style && {style:{...previous?.style,...edit.style}})};
  if (!validCaptionEdit(updated)) throw new Error("Enter valid caption text and source times.");
  return [...edits.filter(e => e !== previous), updated];
}

export function resolveCaption(segment: TranscriptSegment, edit?: CaptionEdit, sourceIn = 0, sourceOut = Infinity) {
  const start = Math.max(sourceIn, edit?.start ?? segment.start);
  const end = Math.min(sourceOut, edit?.end ?? segment.end);
  if (end <= start) return null;
  const words = (edit?.start ?? segment.start) === segment.start && (edit?.end ?? segment.end) === segment.end
    ? segment.words?.filter(w => w.end > start && w.start < end) : undefined;
  const text = (edit?.text ?? (words?.length ? words.map(w => w.word.trim()).join(" ") : segment.text)).replace(/\s+/g," ").trim();
  const timed = words?.filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start && w.word.trim());
  const aligned = timed?.length && timed.map(w=>w.word.trim()).join(" ") === text;
  return text ? {start, end, text, ...(aligned && {words:timed})} : null;
}

export function checkCaptionTiming(segment: TranscriptSegment, segments: TranscriptSegment[], edits: CaptionEdit[], change: CaptionEdit, duration: number) {
  const sourceEdits = new Map(edits.filter(e => e.assetId === change.assetId).map(e => [e.segmentId,e]));
  const previous = sourceEdits.get(segment.id);
  const originalStart = previous?.start ?? segment.start, originalEnd = previous?.end ?? segment.end;
  const start = change.start ?? originalStart, end = change.end ?? originalEnd;
  if (start < 0 || end <= start || end > duration) return "Caption times must fall within the source duration.";
  if (start === originalStart && end === originalEnd) return;
  if (segments.some(other => {
    if (other.id === segment.id) return false;
    const edited = sourceEdits.get(other.id);
    return start < (edited?.end ?? other.end) && end > (edited?.start ?? other.start);
  })) return "This timing overlaps another cue. Adjust the source in or out point.";
}
