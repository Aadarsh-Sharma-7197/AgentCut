import React, { useMemo, useState, useRef, useLayoutEffect } from "react";
import { getRulerTicks, pixelsToTime } from "../../utils/timelineCalculations";

interface TimelineRulerProps {
  timelineDuration: number;
  pps: number;
  timelineWidth: number;
  onSeek: (seconds: number) => void;
  onDeselect?: () => void;
}

export const TimelineRuler: React.FC<TimelineRulerProps> = ({
  timelineDuration,
  pps,
  timelineWidth,
  onSeek,
  onDeselect
}) => {
  const totalSeconds = Math.max(30, timelineDuration + 10);
  const row = useRef<HTMLDivElement>(null);
  const [range,setRange] = useState([0,2000]);
  useLayoutEffect(() => {
    const scroller = row.current?.closest(".timeline-scroll-container");
    if (!scroller) return;
    const update = () => {
      const left = Math.max(0, Math.floor(scroller.scrollLeft/512)*512-512);
      const right = left + scroller.clientWidth + 1536;
      setRange(old => old[0]===left && old[1]===right ? old : [left,right]);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    scroller.addEventListener("scroll",update,{passive:true});
    return () => {observer.disconnect();scroller.removeEventListener("scroll",update);};
  }, []);
  const ticks = useMemo(() => getRulerTicks(totalSeconds, pps, range[0]/pps, range[1]/pps), [totalSeconds, pps,range]);

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    onDeselect?.();
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const seekTime = pixelsToTime(clickX, pps);
    onSeek(seekTime);
  };

  return (
    <div ref={row} className="timeline-ruler-row">
      <div className="ruler-corner-header">
        <span>Tracks / Time</span>
      </div>

      <div
        className="ruler-surface"
        style={{ width: `${timelineWidth}px` }}
        onClick={handleRulerClick}
      >
        {ticks.map((tick, index) => (
          <div
            key={index}
            className={`ruler-tick ${tick.isMajor ? "ruler-tick-major" : "ruler-tick-minor"}`}
            style={{ left: `${tick.position}px` }}
          >
            {tick.isMajor && tick.label && (
              <span className="ruler-tick-label">{tick.label}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

