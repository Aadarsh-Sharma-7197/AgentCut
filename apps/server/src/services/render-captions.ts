import { resolveCaption, type CaptionEdit, type RenderClip, type TranscriptData } from "@agentcut/shared";

function timestamp(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

function captionCues(clips: RenderClip[], transcripts: Map<string, TranscriptData>, edits: CaptionEdit[]) {
  const cues: {start:number;end:number;text:string}[] = [];
  for (const clip of [...clips].sort((a, b) => a.timelineStart - b.timelineStart)) {
    const byId = new Map(edits.filter(e => e.assetId === clip.assetId).map(e => [e.segmentId,e]));
    for (const segment of transcripts.get(clip.assetId)?.segments ?? []) {
      const cue = resolveCaption(segment, byId.get(segment.id), clip.sourceStart, clip.sourceEnd);
      if (cue) cues.push({start:clip.timelineStart + cue.start - clip.sourceStart, end:clip.timelineStart + cue.end - clip.sourceStart, text:cue.text});
    }
  }
  return cues.sort((a,b) => a.start - b.start);
}
export function buildCaptionSrt(clips: RenderClip[], transcripts: Map<string, TranscriptData>, edits: CaptionEdit[] = []): string {
  return captionCues(clips,transcripts,edits).map((cue,i)=>`${i+1}\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\n${cue.text}\n`).join("\n");
}

export function buildFloatingCaptions(clips: RenderClip[], transcripts: Map<string, TranscriptData>, width:number, height:number, edits: CaptionEdit[] = []): string {
  const cues = captionCues(clips,transcripts,edits);
  if (!cues.length) return "";
  const x = Math.round(width/2), y = Math.round(height*.86);
  const fontSize = Math.round(Math.min(height*.054,width*.075));
  const assTime = (seconds:number) => timestamp(seconds).replace(",",".").slice(0,-1);
  const lines = cues.map(({start,end,text}) => {
    const phrase = text.replace(/[{}\\]/g," ");
    const motion = `{\\move(${x},${y+Math.round(fontSize*.55)},${x},${y},0,${Math.min(320,Math.round((end-start)*1000))})}`;
    return `Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${motion}${phrase}`;
  });
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Default,Arial,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00101010,&H70000000,-1,0,0,0,100,100,0,0,1,2,1,2,24,24,16,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
${lines.join("\n")}
`;
}
