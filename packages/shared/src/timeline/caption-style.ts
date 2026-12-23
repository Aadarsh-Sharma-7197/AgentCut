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

export interface CaptionStylePreset {
  id: string;
  label: string;
  description: string;
  style: CaptionStyle;
}

export const CAPTION_PRESETS: readonly CaptionStylePreset[] = [
  {
    id: "clean-documentary",
    label: "Clean Documentary",
    description: "Readable white subtitles over dark plate",
    style: { look: "clean", entrance: "none", font: "Arial", color: "#ffffff", accent: "#ffdf56", size: 4.8, position: 88, duration: 240, outline: 4, background: true }
  },
  {
    id: "creator-short",
    label: "Creator Short",
    description: "Verdana word highlight built for vertical Reels/Shorts",
    style: { look: "highlight", entrance: "rise", font: "Verdana", color: "#ffffff", accent: "#ffdf56", size: 6.0, position: 78, duration: 280, outline: 5, background: false }
  },
  {
    id: "minimal-product",
    label: "Minimal Product",
    description: "Crisp lower-third editorial captions",
    style: { look: "rise", entrance: "rise", font: "Arial", color: "#f8fafc", accent: "#38bdf8", size: 4.4, position: 86, duration: 300, outline: 3, background: true }
  },
  {
    id: "high-energy",
    label: "High Energy",
    description: "Bold pop entrance with crisp outline",
    style: { look: "pop", entrance: "pop", font: "Verdana", color: "#ffffff", accent: "#f97316", size: 6.4, position: 74, duration: 220, outline: 6, background: false }
  },
  {
    id: "educational",
    label: "Educational",
    description: "Georgia serif with green keyword highlight",
    style: { look: "highlight", entrance: "rise", font: "Georgia", color: "#fefce8", accent: "#4ade80", size: 5.2, position: 84, duration: 300, outline: 4, background: true }
  }
] as const;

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
