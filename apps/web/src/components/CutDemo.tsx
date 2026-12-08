import { useRef, useState } from "react";
import samples from "./cutDemoSamples.json";
import "./cut-demo.css";

type Cut = keyof typeof samples;

const audioUrl = (cut: Cut) => `/demo/${cut}.mp3`;

export function CutDemo() {
  const [cut, setCut] = useState<Cut>("original");
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [error, setError] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [portrait, setPortrait] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const sample = samples[cut];
  const pause = sample.pauseEnd - sample.pauseStart;

  function play(player: HTMLAudioElement) {
    setError(false);
    void player.play().catch((reason: unknown) => {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(true);
    });
  }

  function selectCut(next: Cut) {
    const player = audio.current;
    if (!player || cut === next) return;
    const resume = !player.paused;
    player.pause();
    player.src = audioUrl(next);
    setError(false);
    setTime(0);
    setCut(next);
    if (resume) play(player);
  }

  function togglePlayback() {
    const player = audio.current;
    if (!player) return;
    if (player.paused) {
      if (player.ended) player.currentTime = 0;
      play(player);
    } else {
      player.pause();
    }
  }

  return (
    <section id="demo" className="cut-demo" aria-labelledby="cut-demo-title" tabIndex={-1}>
      <div className="cut-demo-copy">
        <h2 id="cut-demo-title">Take the<br/><em>director’s seat.</em></h2>
        <p>Cut the pause in this photography lesson. Switch the frame, cue the voiceover and see how the timing feels.</p>
        <div className="demo-commands">
          <button aria-pressed={cut === "tightened"} onClick={() => selectCut(cut === "original" ? "tightened" : "original")}>{cut === "tightened" ? "Undo pause trim" : "Trim the long pause"} <span aria-hidden="true">↵</span></button>
          <button aria-pressed={portrait} onClick={() => setPortrait(!portrait)}>Vertical frame <span>{portrait ? "9:16" : "16:9"}</span></button>
          <button aria-pressed={captions} onClick={() => setCaptions(!captions)}>Show captions <span>{captions ? "On" : "Off"}</span></button>
        </div>
      </div>
      <div className="cut-demo-console">
        <div className="cut-demo-head"><strong>Light study</strong><span className="cut-demo-duration">{cut === "original" ? "Original take" : "Tight cut"} · {sample.duration.toFixed(2)} s</span></div>
        <div className="demo-matte"><div className="demo-frame" data-portrait={portrait}>
          <div className="demo-scenery" style={{transform:`scale(${1+time/sample.duration*.12})`}} aria-hidden="true"><i/><b/><span/></div>
          {captions && <span className="demo-subtitle">{time < sample.pauseEnd ? "When the light changes," : "watch the edges of the frame."}</span>}
        </div></div>
        <div className="cut-demo-wave" aria-hidden="true">
          <span className="cut-demo-gap" style={{
            left: `${sample.pauseStart / sample.duration * 100}%`,
            width: `${pause / sample.duration * 100}%`
          }} />
          {sample.peaks.map((peak, index) => (
            <i key={index} style={{ height: `${Math.max(3, peak)}%` }}
              className={index / sample.peaks.length < time / sample.duration ? "heard" : undefined} />
          ))}
        </div>
        <div className="cut-demo-controls">
          <button type="button" className="cut-demo-play" onClick={togglePlayback}
            aria-label={`${playing ? "Pause" : "Play"} ${cut} recording`}>
            <span aria-hidden="true" className={playing ? "cut-demo-pause-icon" : "cut-demo-play-icon"} />
            {playing ? "Pause" : "Play sample"}
          </button>
          <span className="cut-demo-pause-time" aria-live="polite">{pause.toFixed(2)} s pause</span>
        </div>
        <label className="demo-scrub">Playhead <input type="range" min={0} max={sample.duration} step=".01" value={time} onChange={event=>{
          const next = Number(event.target.value);
          if(audio.current) {audio.current.currentTime=next; setTime(next);}
        }}/><output>{time.toFixed(2)} s</output></label>
        {error && <p role="status">Playback unavailable. <a href={audioUrl(cut)}>Open the audio file</a></p>}
        <audio ref={audio} src={audioUrl(cut)} preload="metadata"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setTime(sample.duration); }}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onError={() => setError(true)} />
      </div>
    </section>
  );
}
