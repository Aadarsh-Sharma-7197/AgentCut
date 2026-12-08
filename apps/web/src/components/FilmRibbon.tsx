import { useEffect, useRef } from "react";

const TURN = Math.PI * 2;
const FRAME_WIDTH = 160;
const FILM_HEIGHT = 128;
const FRAME_COUNT = 18;
const SLICES_PER_FRAME = 8;

// Draw an original strip of mountain exposures once, then project it onto the loop.
function makeFilmStock() {
  const stock = document.createElement("canvas");
  stock.width = FRAME_COUNT * FRAME_WIDTH;
  stock.height = FILM_HEIGHT;
  const pen = stock.getContext("2d")!;
  pen.fillStyle = "#b0d7b6";
  pen.fillRect(0, 0, stock.width, stock.height);
  for (let frame = 0; frame < FRAME_COUNT; frame++) {
    const start = frame * FRAME_WIDTH;
    pen.save();
    pen.beginPath();
    pen.rect(start + 3, 17, FRAME_WIDTH - 6, 94);
    pen.clip();
    const sky = pen.createLinearGradient(0, 17, 0, 96);
    sky.addColorStop(0, "#23473e");
    sky.addColorStop(0.6, "#a5c6ab");
    sky.addColorStop(1, "#e4edc7");
    pen.fillStyle = sky;
    pen.fillRect(start, 16, FRAME_WIDTH, 95);
    for (let ridge = 0; ridge < 4; ridge++) {
      pen.beginPath();
      pen.moveTo(start, 111);
      for (let x = 0; x <= FRAME_WIDTH; x += 2) {
        const angle = (x + frame * 8) * 0.033 + ridge * 1.7;
        const slope = Math.abs(Math.sin(angle * 0.7)) * 18 + Math.sin(angle * 1.6) * 7;
        const detail = Math.sin(angle * 7.3) * 1.6 + Math.sin(angle * 15.1);
        pen.lineTo(start + x, 32 + ridge * 14 + slope + detail);
      }
      pen.lineTo(start + FRAME_WIDTH, 111);
      pen.fillStyle = ["#a8c8b2", "#71998a", "#446e62", "#254d43"][ridge];
      pen.fill();
    }
    pen.restore();
    pen.fillStyle = "#295044";
    pen.font = "7px monospace";
    pen.fillText(String(frame + 1).padStart(2, "0") + "A", start + 2, 126);
    pen.fillRect(start + 1, 16, FRAME_WIDTH - 2, 1);
    pen.fillRect(start + 1, 110, FRAME_WIDTH - 2, 1);
    pen.globalCompositeOperation = "destination-out";
    for (let hole = 0; hole < 4; hole++) {
      for (const y of [4, 115]) {
        pen.beginPath();
        pen.roundRect(start + 21 + hole * 40, y, 16, 8, 1.8);
        pen.fill();
      }
    }
    pen.globalCompositeOperation = "source-over";
  }
  return stock;
}

export function FilmRibbon() {
  const element = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = element.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const stock = makeFilmStock();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let width = 0;
    let height = 0;
    let request = 0;
    let time = 0;
    let last = 0;
    let targetX = 0;
    let targetY = 0;
    let tiltX = 0;
    let tiltY = 0;

    function draw() {
      if (!context || !width || !height) return;
      const scale = Math.min(width / 2.99, height / 2.31);
      const yaw = 0.19 + Math.sin(time * 0.22) * 0.08 + tiltX * 0.13;
      const pitch = -0.19 + tiltY * 0.12;
      const roll = -0.35 + Math.sin(time * 0.16) * 0.038;
      function project(x: number, y: number, z: number) {
        const side = x * Math.cos(yaw) + z * Math.sin(yaw);
        const depth = z * Math.cos(yaw) - x * Math.sin(yaw);
        const up = y * Math.cos(pitch) - depth * Math.sin(pitch);
        const rotatedZ = depth * Math.cos(pitch) + y * Math.sin(pitch);
        const perspective = scale * 4.5 / (4.5 - rotatedZ);
        return {
          x: width / 2 + (side * Math.cos(roll) - up * Math.sin(roll)) * perspective,
          y: height / 2 + (up * Math.cos(roll) + side * Math.sin(roll)) * perspective,
          z: rotatedZ
        };
      }
      const count = FRAME_COUNT * SLICES_PER_FRAME;
      const edges = Array.from({ length: count + 1 }, (_, i) => {
        const t = i / count * TURN;
        const x = Math.cos(t) * 1.12;
        const y = Math.sin(2 * t) * 0.55;
        const z = Math.sin(t) * 0.66;
        // The strip's cross-section rotates around its local tangent.
        const angle = 0.58 + 0.72 * Math.cos(t - 1.2);
        const dx = Math.cos(t) * Math.sin(angle) * 0.26;
        const dy = Math.cos(angle) * 0.26;
        const dz = Math.sin(t) * Math.sin(angle) * 0.26;
        return { top: project(x - dx, y - dy, z - dz), bottom: project(x + dx, y + dy, z + dz) };
      });
      const slices = Array.from({ length: count }, (_, i) => i);
      slices.sort((a, b) => edges[a].top.z + edges[a].bottom.z - edges[b].top.z - edges[b].bottom.z);
      context.clearRect(0, 0, width, height);
      const sliceWidth = FRAME_WIDTH / SLICES_PER_FRAME;
      for (const i of slices) {
        const left = edges[i];
        const right = edges[i + 1];
        const depth = (left.top.z + left.bottom.z) / 2;
        const light = 0.65 + depth * 0.31 + Math.cos(i / count * TURN * 2 - 1) * 0.12;
        context.save();
        context.globalAlpha = Math.max(0.4, Math.min(1, light));
        context.beginPath();
        context.moveTo(left.top.x, left.top.y);
        context.lineTo(right.top.x, right.top.y);
        context.lineTo(right.bottom.x, right.bottom.y);
        context.lineTo(left.bottom.x, left.bottom.y);
        context.closePath();
        context.clip();
        context.transform(
          (right.top.x + right.bottom.x - left.top.x - left.bottom.x) / (2 * sliceWidth),
          (right.top.y + right.bottom.y - left.top.y - left.bottom.y) / (2 * sliceWidth),
          (left.bottom.x - left.top.x) / FILM_HEIGHT,
          (left.bottom.y - left.top.y) / FILM_HEIGHT,
          left.top.x, left.top.y
        );
        context.drawImage(stock, i * sliceWidth, 0, sliceWidth, FILM_HEIGHT, -1, 0, sliceWidth + 2, FILM_HEIGHT);
        context.restore();
        context.beginPath();
        context.moveTo(left.top.x, left.top.y);
        context.lineTo(right.top.x, right.top.y);
        context.moveTo(left.bottom.x, left.bottom.y);
        context.lineTo(right.bottom.x, right.bottom.y);
        context.strokeStyle = `rgba(224,251,211,${Math.max(0.18, light - 0.08)})`;
        context.lineWidth = 0.8;
        context.stroke();
      }
    }
    function tick(now: number) {
      request = 0;
      if (!visible || document.hidden) return;
      if (now - last >= 32) {
        time += Math.min((now - last) / 1000, 0.05);
        last = now;
        tiltX += (targetX - tiltX) * 0.1;
        tiltY += (targetY - tiltY) * 0.1;
        draw();
      }
      if (!motion.matches) request = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(request);
      if (visible && !document.hidden) {
        draw();
        if (!motion.matches) request = requestAnimationFrame(tick);
      }
    }
    function resize() {
      if (!canvas || !context) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      sync();
    }
    function move(event: PointerEvent) {
      const rect = canvas!.getBoundingClientRect();
      targetX = (event.clientX - rect.left) / rect.width * 2 - 1;
      targetY = (event.clientY - rect.top) / rect.height * 2 - 1;
    }
    function resetTilt() {
      targetX = 0;
      targetY = 0;
    }
    const size = new ResizeObserver(resize);
    size.observe(canvas);
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    visibility.observe(canvas);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerleave", resetTilt);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    resize();
    return () => {
      cancelAnimationFrame(request);
      size.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerleave", resetTilt);
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return <canvas ref={element} aria-hidden="true" style={{ width: "100%", height: "100%", display: "block" }} />;
}
