import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rm } from "node:fs/promises";
import path from "node:path";
import { getFFmpegPath } from "../utils/ffmpeg.js";

const demuxers: Record<string,string> = {".png":"png_pipe",".jpg":"jpeg_pipe",".jpeg":"jpeg_pipe",".gif":"gif"};

export async function extractVisual(file:string, format:"png"|"gif", start:number, duration:number) {
  const output = format === "png"
    ? ["-frames:v","1","-vf","scale=w='min(iw,1920)':h='min(ih,1920)':force_original_aspect_ratio=decrease","-c:v","png","-f","image2pipe"]
    : ["-t",String(duration),"-vf","fps=12,scale=w='min(iw,640)':h='min(ih,640)':force_original_aspect_ratio=decrease,split[a][b];[a]palettegen[p];[b][p]paletteuse","-loop","0","-f","gif"];
  const {stdout} = await promisify(execFile)(getFFmpegPath(),["-nostdin","-v","error","-protocol_whitelist","file",
    "-ss",String(start),"-i",file,"-map","0:v:0","-an",...output,"pipe:1"],
    {encoding:"buffer",timeout:45000,maxBuffer:24*1024*1024,windowsHide:true});
  if (!stdout.length) throw Error("No picture at this time.");
  return stdout;
}

/** Convert a staged picture upload to a seekable, silent eight-second timeline asset. */
export async function prepareTimelineMedia(staged: string): Promise<string> {
  const demuxer = demuxers[path.extname(staged).toLowerCase()];
  if (!demuxer) return staged;
  const output = staged + ".mp4";
  try {
    const isGif = demuxer === "gif";
    await promisify(execFile)(getFFmpegPath(), ["-nostdin","-v","error","-protocol_whitelist","file",
      "-f",demuxer,...(isGif ? ["-ignore_loop","1","-stream_loop","-1"] : []),"-i",staged,
      "-an","-vf","scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30"+(isGif?"":",tpad=stop_mode=clone:stop_duration=8"),
      "-t","8","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart",output],{timeout:90000,windowsHide:true});
    await rm(staged);
    return output;
  } catch {
    await rm(output,{force:true});
    throw Error("Could not create a clip from this picture. Choose a readable PNG, JPEG or GIF.");
  }
}
