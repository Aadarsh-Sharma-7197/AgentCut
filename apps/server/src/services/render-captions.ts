import { captionEntrance, captionStyleAt, validStyleRange, type CaptionStyleRange, validStylePatch, type CaptionStyle, resolveCaption, segmentCaptionPhrases, type CaptionEdit, type RenderClip, type TranscriptData } from "@agentcut/shared";

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

function captionCues(clips: RenderClip[], transcripts: Map<string, TranscriptData>, edits: CaptionEdit[]) {
  const cues: {start:number;end:number;text:string;style?:Partial<CaptionStyle>;words?:{word:string;start:number;end:number}[]}[] = [];
  for (const clip of [...clips].sort((a, b) => a.timelineStart - b.timelineStart)) {
    const byId = new Map(edits.filter(e => e.assetId === clip.assetId).map(e => [e.segmentId,e]));
    for (const segment of transcripts.get(clip.assetId)?.segments ?? []) {
      const cue = resolveCaption(segment, byId.get(segment.id), clip.sourceStart, clip.sourceEnd);
      if (cue) {
        const offset = clip.timelineStart - clip.sourceStart;
        const cueStyle = byId.get(segment.id)?.style;
        const mappedWords = cue.words?.map((w) => ({
          word: w.word.trim(),
          start: offset + Math.max(cue.start, w.start),
          end: offset + Math.min(cue.end, w.end)
        }));
        const phrases = segmentCaptionPhrases({
          start: offset + cue.start,
          end: offset + cue.end,
          text: cue.text,
          ...(mappedWords ? { words: mappedWords } : {})
        });
        for (const p of phrases) {
          cues.push({
            start: p.start,
            end: p.end,
            text: p.text,
            style: cueStyle,
            ...(p.words ? { words: p.words } : {})
          });
        }
      }
    }
  }
  return cues.sort((a,b) => a.start - b.start);
}
export function buildCaptionSrt(clips: RenderClip[], transcripts: Map<string, TranscriptData>, edits: CaptionEdit[] = []): string {
  return captionCues(clips,transcripts,edits).map((cue,i)=>`${i+1}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`).join("\n");
}

export function buildCaptionVtt(clips: RenderClip[], transcripts: Map<string, TranscriptData>, edits: CaptionEdit[] = []): string {
  const cues = captionCues(clips, transcripts, edits);
  if (!cues.length) return "";
  const time = (seconds: number) => timestamp(seconds).replace(",", ".");
  const blocks = cues.map(({start, end, text}) => {
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `${time(start)} --> ${time(end)}\n${escaped}\n`;
  });
  return "WEBVTT\n\n" + blocks.join("\n");
}

export function buildFloatingCaptions(clips: RenderClip[], transcripts: Map<string, TranscriptData>, width:number, height:number, edits: CaptionEdit[] = [], sequenceStyle?: Partial<CaptionStyle>, ranges:CaptionStyleRange[] = []): string {
  const cues = captionCues(clips,transcripts,edits);
  if (!cues.length) return "";
  const assTime = (seconds:number) => timestamp(seconds).replace(",",".").slice(0,-1);
  const assColor = (hex:string) => "&H"+hex.slice(5)+hex.slice(3,5)+hex.slice(1,3)+"&";
  const safeText = (text:string) => text.replace(/[{}\\]/g," ");
  const lines:string[] = [];
  if (!ranges.every(validStyleRange)) throw new Error("Invalid caption style range.");
  for (const original of cues) {
    const bounds=[...new Set([original.start,original.end,...ranges.flatMap(r=>[r.start,r.end]).filter(t=>t>original.start && t<original.end)])].sort((a,b)=>a-b);
    for (let part=1;part<bounds.length;part++) {
      const cue={...original,start:bounds[part-1],end:bounds[part]};
      if ([sequenceStyle,cue.style].some(s=>s !== undefined && !validStylePatch(s))) throw new Error("Invalid caption style.");
      const style = captionStyleAt(sequenceStyle,cue.style,ranges,cue.start);
      const size = Math.min(height*style.size/100,width*.075);
      const x = Math.round(width/2), y = Math.round(height*style.position/100);
      const ms = Math.min(style.duration,Math.round(1000*(cue.end-cue.start)));
      const entrance=captionEntrance(style);
      const words = style.look==="highlight" ? cue.words : undefined;
      const times = [...new Set([cue.start,...(words?.flatMap(w=>[w.start,w.end]).filter(t=>t>cue.start && t<cue.end) ?? []),cue.end])].sort((a,b)=>a-b);
      for (let i=0;i<times.length-1;i++) {
        const start=assTime(times[i]), end=assTime(times[i+1]);
        if (start===end) continue;
        const elapsed=Math.round((times[i]-cue.start)*1000);
        const remaining=Math.max(0,ms-elapsed);
        const progress=ms ? Math.min(1,elapsed/ms) : 1;
        const scale=85+15*progress;
        const position = entrance==="rise" && remaining ? `\\move(${x},${y+Math.round(size*.55*(1-progress))},${x},${y},0,${remaining})` : `\\pos(${x},${y})`;
        const pop = entrance==="pop" && remaining ? `\\fscx${scale}\\fscy${scale}\\t(0,${remaining},\\fscx100\\fscy100)` : "";
        const base = `{${position}${pop}\\fn${style.font}\\fs${size.toFixed(2)}\\1c${assColor(style.color)}\\bord${(size*style.outline/100).toFixed(2)}}`;
        const linesArr = cue.text.split("\n");
        const line1WordCount = linesArr.length > 1 ? linesArr[0].trim().split(/\s+/).length : Infinity;
        const phrase = words ? words.map((w, idx) => {
          const sep = idx === 0 ? "" : (idx === line1WordCount ? "\\N" : " ");
          const tok = times[i] >= w.start && times[i] < w.end
            ? `{\\1c${assColor(style.accent)}}${safeText(w.word)}{\\1c${assColor(style.color)}}`
            : safeText(w.word);
          return `${sep}${tok}`;
        }).join("") : safeText(cue.text).replace(/\r?\n/g, "\\N");
        lines.push(`Dialogue: 0,${start},${end},${style.background?"Box":"Default"},,0,0,0,,${base}${phrase}`);
      }
    }
  }
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Box,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00101010,&H00101010,-1,0,0,0,100,100,0,0,3,2,0,2,${Math.round(width*.05)},${Math.round(width*.05)},16,1
Style: Default,Arial,48,&H00FFFFFF,&H00FFFFFF,&H00101010,&H70000000,-1,0,0,0,100,100,0,0,1,2,0,2,${Math.round(width*.05)},${Math.round(width*.05)},16,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
${lines.join("\n")}
`;
}
