import type { TranscriptSegment } from "@agentcut/shared";

export interface DiscoveredChapter {
  id: string;
  type: "chapter";
  start: number;
  end: number;
  matchedText: string;
  reason: string;
}

export interface DiscoveredHighlight {
  id: string;
  type: "highlight" | "hook";
  start: number;
  end: number;
  matchedText: string;
  reason: string;
  score: number;
}

/** Use spoken topic cues and longer pauses to propose navigable source chapters with reasons. */
export function discoverChapters(segments: TranscriptSegment[]): DiscoveredChapter[] {
  const chapters: DiscoveredChapter[] = [];
  for (const cue of segments) {
    const text = cue.text.trim();
    if (!text || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) continue;
    const prior = chapters.at(-1);
    const age = prior ? cue.start - prior.start : 0;
    const gap = prior ? Math.max(0, cue.start - prior.end) : 0;
    const topic = /^(?:next\b|finally\b|first\b|now let['’]?s\b|moving on\b|the next\b|step \w+)/i.test(text);
    if (!prior || (age >= 20 && (topic || gap >= 2.5)) || age >= 120) {
      let reason = "Opening section";
      if (prior) {
        if (topic) reason = "Topic transition marker in speech";
        else if (gap >= 2.5) reason = `Preceded by ${gap.toFixed(1)}s pause`;
        else reason = "2-minute chapter boundary";
      }
      chapters.push({
        id: "chapter-" + cue.id,
        type: "chapter",
        start: cue.start,
        end: cue.end,
        matchedText: text.split(/\s+/).slice(0, 12).join(" "),
        reason
      });
    } else {
      prior.end = Math.max(prior.end, cue.end);
    }
  }
  return chapters;
}

export function findRepeatedTakes(segments: TranscriptSegment[]) {
  const recent: { cue: TranscriptSegment; phrases: Set<string> }[] = [];
  const matches = [];
  for (const cue of segments) {
    const words = cue.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length < 5 || cue.end <= cue.start) continue;
    const phrases = new Set(words.slice(1).map((w, i) => words[i] + " " + w));
    const prior = recent.slice().reverse().find((other) => {
      if (other.cue.end > cue.start || cue.start - other.cue.end > 90) return false;
      const shared = [...phrases].filter((p) => other.phrases.has(p)).length;
      return (2 * shared) / (other.phrases.size + phrases.size) >= 0.72;
    });
    if (prior) matches.push({ first: prior.cue, second: cue });
    recent.push({ cue, phrases });
    if (recent.length > 8) recent.shift();
  }
  return matches;
}

/**
 * Group consecutive speech cues into candidate excerpts and rank both opening hooks and
 * strongest mid/late moments with explicit timestamped selection reasons.
 */
export function shortlistHighlights(segments: TranscriptSegment[]): Array<Omit<DiscoveredHighlight, "score">> {
  const candidates: DiscoveredHighlight[] = [];
  let group: TranscriptSegment[] = [];

  function finish() {
    if (!group.length) return;
    const first = group[0];
    const last = group[group.length - 1];
    const duration = last.end - first.start;
    const combinedText = group.map((c) => c.text.trim()).join(" ");
    const words = combinedText.split(/\s+/u).filter(Boolean);
    if (words.length >= 4 && duration >= 2) {
      const hookMatch = first.text.match(/[?？]|\b(why|how|secret|mistake|instead|learned|surprising|important|never|stop|actually)\b/i);
      const isComplete = /[.!?。！？]$/.test(last.text.trim());
      const wps = words.length / Math.max(0.5, duration);
      const paceBonus = Math.min(1.2, wps / 2.8);
      const durationBonus = duration >= 6 && duration <= 35 ? 0.6 : 0;
      const score = (hookMatch ? 2.4 : 0) + (isComplete ? 1.0 : 0) + paceBonus + durationBonus;

      const reasons: string[] = [];
      if (hookMatch) {
        reasons.push(
          first.text.includes("?") || first.text.includes("？")
            ? "Direct question hook"
            : `Hook trigger ('${hookMatch[0]}')`
        );
      }
      if (first.start > 30) {
        reasons.push(`Strong moment after opening (at ${first.start.toFixed(1)}s)`);
      }
      if (isComplete) reasons.push("Clean ending punctuation");
      reasons.push(`${duration.toFixed(1)}s duration · ${wps.toFixed(1)} wps`);

      candidates.push({
        id: (hookMatch ? "hook-" : "highlight-") + first.id,
        type: hookMatch ? "hook" : "highlight",
        start: first.start,
        end: last.end,
        matchedText: first.text.trim(),
        reason: reasons.join(" · "),
        score
      });
    }
    group = [];
  }

  for (const cue of segments) {
    if (!cue.text.trim() || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start) continue;
    if (group.length && (cue.start - group[group.length - 1].end > 2 || cue.end - group[0].start > 45)) finish();
    if (cue.end - cue.start > 45 || (group.length && cue.start < group[group.length - 1].end)) continue;
    group.push(cue);
    if (cue.end - group[0].start >= 20 && /[.!?。！？]$/.test(cue.text.trim())) finish();
  }
  finish();

  const selected: DiscoveredHighlight[] = [];
  for (const item of candidates.sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (selected.every((s) => item.end <= s.start || item.start >= s.end)) selected.push(item);
    if (selected.length === 3) break;
  }
  return selected.map(({ score: _score, ...moment }) => moment);
}
