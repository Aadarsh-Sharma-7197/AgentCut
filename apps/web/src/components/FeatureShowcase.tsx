import { useEffect, useRef, useState } from "react";
import "../styles/showcase.css";

const chapters = [
  { label: "Footage intelligence", title: "Find the line worth keeping.", body: "Search the transcript and scene index for a moment in your recording. Keep its source timecode close while you decide where the story begins." },
  { label: "Agent edits", title: "Give the cut a direction.", body: "Ask the agent to split a clip or tighten an opening. Review the proposed timeline changes, then apply them together." },
  { label: "Finishing tools", title: "Leave your own fingerprints.", body: "Settle the pacing on the timeline, add captions and send the sequence to render. Your original recording stays intact." },
];

/*!
 * Predictive Arc renderer adapted from ThreeUI Community
 * https://github.com/MengTo/threeui/blob/68802d5428071ada5c20db8094b1649e6bb770ed/src/shaders/predictive-arc/predictiveArcRenderer.ts
 * MIT License. Copyright (c) 2026 Meng To
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
function ArcMonitor({ chapter }: { chapter: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let visible = false;
    function draw() {
      frame = 0;
      if (!canvas || !context) return;
      const bounds = canvas.getBoundingClientRect();
      const width = Math.round(bounds.width);
      const height = Math.round(bounds.height);
      if (!width || !height) return;
      const scale = Math.min(devicePixelRatio, 2);
      if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
      }
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      const phase = reduced.matches ? 0 : (window.innerHeight - bounds.top) / window.innerHeight * 3;
      for (let x = 0; x < width; x += 6) {
        const nx = (x - width / 2) / (width * 0.75);
        const curve = height * (0.28 + nx * nx * 0.82);
        const thickness = height * (0.32 + (1 - Math.abs(nx)) * 0.27);
        for (let y = 0; y < height; y += 6) {
          const distance = Math.abs(y - curve);
          if (distance >= thickness) continue;
          const intensity = (1 - distance / thickness) *
            (0.7 + Math.sin(x * 0.015 + phase) * Math.cos(y * 0.02 + phase) * 0.3) *
            (1 - Math.pow(Math.abs(nx), 2.5));
          context.fillStyle = `rgba(195,232,156,${intensity})`;
          context.fillRect(x, y, 5.5 * intensity, 5.5 * intensity);
        }
      }
    }
    const update = () => { if (visible && !frame) frame = requestAnimationFrame(draw); };
    const onScroll = () => { if (!reduced.matches) update(); };
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    const resize = new ResizeObserver(update);
    resize.observe(canvas);
    visibility.observe(canvas);
    window.addEventListener("scroll", onScroll, { passive: true });
    reduced.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      window.removeEventListener("scroll", onScroll);
      reduced.removeEventListener("change", update);
    };
  }, []);

  return <div className="ac-feature-monitor" aria-hidden="true">
    <div className="ac-monitor-bar"><span>Sequence monitor</span><span>REC 01</span></div>
    <div className="ac-monitor-picture"><canvas ref={ref} /><div key={chapter} className="ac-monitor-detail">
      {chapter === 0 && <><small>Transcript match · 00:18</small><strong>“That’s when it clicked.”</strong></>}
      {chapter === 1 && <><small>Agent instruction</small><strong>“Open with that line.”</strong></>}
      {chapter === 2 && <><small>Caption preview</small><strong>That’s when it clicked.</strong></>}
    </div></div>
    <div className="ac-monitor-tracks" data-stage={chapter}>
      <div><small>Video</small><span className="ac-monitor-clips"><b/><b/><b/></span></div>
      <div><small>Audio</small><span className="ac-monitor-sound"/></div>
      <div><small>Captions</small><span className="ac-monitor-captions"><b/><b/><b/></span></div>
    </div>
  </div>;
}

export function FeatureShowcase() {
  const [active, setActive] = useState(0);
  const chaptersRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const group = chaptersRef.current;
    if (!group) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.chapter));
    }, { rootMargin: "-35% 0px -45% 0px" });
    for (const child of group.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  return <section id="features" aria-labelledby="feature-showcase-title" className="ac-features">
    <h2 id="feature-showcase-title">From first take<br/>to <em>final frame.</em></h2>
    <div className="ac-feature-layout">
      <div className="ac-feature-screen"><ArcMonitor chapter={active}/></div>
      <div className="ac-feature-chapters" ref={chaptersRef}>
        {chapters.map((item, index) => <article key={item.label} data-chapter={index} data-active={active === index}>
          <span>{item.label}</span><h3>{item.title}</h3><p>{item.body}</p>
          <div className="ac-feature-mobile"><ArcMonitor chapter={index}/></div>
        </article>)}
      </div>
    </div>
  </section>;
}
