import type { TranscriptSegment } from "../analysis/types.js";
import type { CaptionEdit } from "./types.js";

export function validCaptionEdit(edit: CaptionEdit): boolean {
  return !!edit && typeof edit.assetId === "string" && !!edit.assetId && Number.isInteger(edit.segmentId) &&
    edit.segmentId >= 0 && (edit.text === undefined || (typeof edit.text === "string" && !!edit.text.trim() && edit.text.length <= 2000)) &&
    (edit.start === undefined || (Number.isFinite(edit.start) && edit.start >= 0)) &&
    (edit.end === undefined || (Number.isFinite(edit.end) && edit.end > (edit.start ?? 0))) &&
    (edit.start !== undefined || edit.end !== undefined || edit.text !== undefined);
}

export function withCaptionEdit(edits: CaptionEdit[] = [], edit: CaptionEdit): CaptionEdit[] {
  const previous = edits.find(e => e.assetId === edit.assetId && e.segmentId === edit.segmentId);
  const updated = {...previous, ...edit};
  if (!validCaptionEdit(updated)) throw new Error("Enter valid caption text and source times.");
  return [...edits.filter(e => e !== previous), updated];
}

export function resolveCaption(segment: TranscriptSegment, edit?: CaptionEdit, sourceIn = 0, sourceOut = Infinity) {
  const start = Math.max(sourceIn, edit?.start ?? segment.start);
  const end = Math.min(sourceOut, edit?.end ?? segment.end);
  if (end <= start) return null;
  const words = edit?.start === undefined && edit?.end === undefined
    ? segment.words?.filter(w => w.end > start && w.start < end) : undefined;
  const text = (edit?.text ?? (words?.length ? words.map(w => w.word.trim()).join(" ") : segment.text)).replace(/\s+/g," ").trim();
  return text ? {start, end, text} : null;
}
