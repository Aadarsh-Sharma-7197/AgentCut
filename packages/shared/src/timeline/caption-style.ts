export const captionLooks = ["clean", "rise", "pop", "highlight"] as const;
export type CaptionStyle = {
  look: typeof captionLooks[number];
  entrance?: "none" | "rise" | "pop";
  font: "Arial" | "Georgia" | "Verdana";
  color: string;
  accent: string;
  size: number; // Percentage of frame height
  position: number; // Baseline as percentage from the top
  duration: number; // Entrance in milliseconds
  outline: number; // Relative to font size, percent
  background: boolean;
};
export const defaultCaptionStyle: CaptionStyle = {
  look:"rise", font:"Arial", color:"#ffffff", accent:"#ffdf56", size:5.4,
  position:86, duration:320, outline:4, background:false
};

export function validStylePatch(value: unknown): value is Partial<CaptionStyle> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key,v]) => {
    switch (key) {
      case "entrance": return ["none","rise","pop"].includes(v);
      case "look": return captionLooks.includes(v);
      case "font": return ["Arial","Georgia","Verdana"].includes(v);
      case "color": case "accent": return typeof v === "string" && /^#[a-f0-9]{6}$/i.test(v);
      case "background": return typeof v === "boolean";
      case "size": return Number.isFinite(v) && v >= 2 && v <= 10;
      case "position": return Number.isFinite(v) && v >= 15 && v <= 95;
      case "outline": return Number.isFinite(v) && v >= 0 && v <= 10;
      case "duration": return Number.isInteger(v) && v >= 0 && v <= 1000;
      default: return false;
    }
  });
}

export interface CaptionStyleRange {start:number; end:number; style:Partial<CaptionStyle>}
export function validStyleRange(range:CaptionStyleRange) {
  return !!range && Number.isFinite(range.start) && Number.isFinite(range.end) && range.start>=0 && range.end>range.start && validStylePatch(range.style);
}
export function captionStyleAt(sequence:Partial<CaptionStyle> | undefined, cue:Partial<CaptionStyle> | undefined, ranges:CaptionStyleRange[] | undefined, time:number):CaptionStyle {
  const style={...defaultCaptionStyle,...sequence,...cue};
  for(const range of ranges ?? []) if(time>=range.start && time<range.end) Object.assign(style,range.style);
  return style;
}

export function captionEntrance(style:CaptionStyle):"none"|"rise"|"pop" {
  return style.entrance ?? (style.look==="rise" || style.look==="pop" ? style.look : "none");
}
