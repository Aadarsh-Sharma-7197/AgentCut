import type { TranscriptSegment, TranscriptWord } from "../analysis/types.js";
import { validStylePatch } from "./caption-style.js";
import type { CaptionEdit } from "./types.js";

export interface CaptionPhraseCue {
  start: number;
  end: number;
  text: string;
  words?: TranscriptWord[];
}

export interface SegmentCaptionOptions {
  maxLineChars?: number;
  maxPhraseChars?: number;
  pauseSplitSec?: number;
}

const NUMERIC_TOKEN_RE = /^\$?\d+(?:[.,]\d+)?$/;
const UNIT_TOKEN_RE = /^(?:%|percent|lakh|lakhs|crore|crores|million|billion|thousand|k|m|b|ms|sec|secs|seconds?|minutes?|mins?|hours?|days?|users?|teams?|x)[.,!?]*$/i;

function isNumericUnitPair(leftWord: string, rightWord: string): boolean {
  return NUMERIC_TOKEN_RE.test(leftWord.trim()) && UNIT_TOKEN_RE.test(rightWord.trim());
}

function wrapTwoBalancedLines(text: string, maxLineChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLineChars || !clean.includes(" ")) {
    return clean;
  }
  const words = clean.split(" ");
  let bestIdx = -1;
  let bestDiff = Infinity;
  let leftLen = 0;
  for (let i = 0; i < words.length - 1; i++) {
    leftLen += (i > 0 ? 1 : 0) + words[i].length;
    if (isNumericUnitPair(words[i], words[i + 1])) continue;
    const rightLen = clean.length - leftLen - 1;
    const diff = Math.abs(leftLen - rightLen);
    if (leftLen <= maxLineChars && rightLen <= maxLineChars && diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) {
    // Fallback closest split near midpoint without dropping characters or splitting numeric units
    const mid = clean.length / 2;
    let accum = 0;
    bestIdx = 0;
    bestDiff = Infinity;
    for (let i = 0; i < words.length - 1; i++) {
      accum += (i > 0 ? 1 : 0) + words[i].length;
      if (isNumericUnitPair(words[i], words[i + 1]) && words.length > 2) continue;
      const d = Math.abs(accum - mid);
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = i;
      }
    }
  }
  return `${words.slice(0, bestIdx + 1).join(" ")}\n${words.slice(bestIdx + 1).join(" ")}`;
}

/**
 * Splits a resolved cue into readable 1–2 line subtitle phrases using punctuation,
 * inter-word speech pauses, and balanced line wrapping—without altering underlying
 * transcript words, numbers, units, or proper nouns, and without inventing word timings.
 */
export function segmentCaptionPhrases(
  cue: { start: number; end: number; text: string; words?: TranscriptWord[] },
  options?: SegmentCaptionOptions
): CaptionPhraseCue[] {
  const maxLineChars = options?.maxLineChars ?? 24;
  const maxPhraseChars = options?.maxPhraseChars ?? 42;
  const pauseSplitSec = options?.pauseSplitSec ?? 0.42;
  const cleanText = cue.text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!cleanText || cue.end <= cue.start) return [];

  if (cue.words && cue.words.length > 0) {
    const phrases: CaptionPhraseCue[] = [];
    let bucket: TranscriptWord[] = [];

    const flush = () => {
      if (bucket.length === 0) return;
      const textRaw = bucket.map((w) => w.word.trim()).join(" ");
      const wrapped = wrapTwoBalancedLines(textRaw, maxLineChars);
      phrases.push({
        start: Math.max(cue.start, bucket[0].start),
        end: Math.min(cue.end, bucket[bucket.length - 1].end),
        text: wrapped,
        words: bucket
      });
      bucket = [];
    };

    for (let i = 0; i < cue.words.length; i++) {
      const w = cue.words[i];
      const prev = bucket[bucket.length - 1];
      const prevTextLen = bucket.reduce((acc, item, idx) => acc + (idx > 0 ? 1 : 0) + item.word.trim().length, 0);
      const nextWord = w.word.trim();

      if (prev) {
        const pause = w.start - prev.end;
        const prevEndsSentence = /[.!?]$/.test(prev.word.trim());
        const prevEndsClause = /[,;:—]$/.test(prev.word.trim());
        const gluedMetric = isNumericUnitPair(prev.word, nextWord);
        const remainingAfter = cue.words.length - 1 - i;
        const trailingOrphan = remainingAfter === 0 && bucket.length >= 2 && prevTextLen + 1 + nextWord.length <= maxPhraseChars + 8;
        if (
          !gluedMetric &&
          !trailingOrphan &&
          (
            prevEndsSentence ||
            pause >= pauseSplitSec ||
            (prevEndsClause && prevTextLen >= 16) ||
            (bucket.length >= 2 && prevTextLen + 1 + nextWord.length > maxPhraseChars)
          )
        ) {
          flush();
        }
      }
      bucket.push(w);
    }
    flush();

    return phrases.filter((p) => p.end > p.start && p.text.trim().length > 0);
  }

  // Fallback without word timings: split cleanly on punctuation or balanced phrase length
  // without inventing word-level alignment timestamps.
  if (cleanText.length <= maxPhraseChars && !/[.!?]\s+/.test(cleanText)) {
    return [{ start: cue.start, end: cue.end, text: wrapTwoBalancedLines(cleanText, maxLineChars) }];
  }

  const sentences = cleanText.split(/(?<=[.!?])\s+/).filter(Boolean);
  const rawChunks: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxPhraseChars) {
      rawChunks.push(s);
    } else {
      const tokens = s.split(" ");
      let cur = "";
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const prevTok = cur ? cur.split(" ").pop() || "" : "";
        const gluedMetric = prevTok ? isNumericUnitPair(prevTok, tok) : false;
        const isLastOrphan = i === tokens.length - 1 && tok.length <= 6 && cur.length + 1 + tok.length <= maxPhraseChars + 6;
        if (cur && !gluedMetric && !isLastOrphan && cur.length + 1 + tok.length > maxPhraseChars) {
          rawChunks.push(cur);
          cur = tok;
        } else {
          cur = cur ? `${cur} ${tok}` : tok;
        }
      }
      if (cur) rawChunks.push(cur);
    }
  }

  const totalChars = rawChunks.reduce((sum, c) => sum + c.length, 0) || 1;
  const totalDur = cue.end - cue.start;
  let cursor = cue.start;
  return rawChunks.map((chunk, idx) => {
    const share = idx === rawChunks.length - 1 ? cue.end - cursor : (totalDur * chunk.length) / totalChars;
    const end = idx === rawChunks.length - 1 ? cue.end : Math.min(cue.end, Math.round((cursor + share) * 1000) / 1000);
    const out: CaptionPhraseCue = {
      start: Math.round(cursor * 1000) / 1000,
      end: Math.max(cursor + 0.05, end),
      text: wrapTwoBalancedLines(chunk, maxLineChars)
    };
    cursor = out.end;
    return out;
  });
}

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
