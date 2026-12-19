import argparse
import json
import sys
import warnings
import numpy as np

ANALYSIS_VERSION = "librosa-beats-v1"


def analyze_beats(audio_path: str) -> dict:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            import librosa

        y, sr = librosa.load(audio_path, sr=22050, mono=True)
    except Exception as exc:
        return {
            "success": False,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "beats": [],
            "reason": f"Failed to decode audio: {exc}",
        }

    duration = float(len(y)) / float(sr) if sr > 0 else 0.0
    if duration < 1.5 or len(y) == 0:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Audio is too short for reliable beat detection.",
        }

    rms = float(np.sqrt(np.mean(np.square(y))))
    peak = float(np.max(np.abs(y)))
    if peak < 0.008 or rms < 0.002:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Audio track is silent or too faint for beat synchronization.",
        }

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        onset_env = librosa.onset.onset_strength(y=y, sr=sr)

    if len(onset_env) < 16:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Insufficient rhythmic frames for beat detection.",
        }

    onset_max = float(np.max(onset_env))
    onset_std = float(np.std(onset_env))
    onset_mean = float(np.mean(onset_env))
    if onset_max < 0.35 or onset_std < 0.12 or onset_mean <= 0.0:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Track lacks rhythmic transients (constant/ambient sound); no beats fabricated.",
        }

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        tempo, beat_frames = librosa.beat.beat_track(
            onset_envelope=onset_env,
            sr=sr,
            units="frames",
            trim=True,
        )
        beat_times = librosa.frames_to_time(beat_frames, sr=sr)

    beats = [round(float(t), 3) for t in beat_times if 0.0 <= float(t) < duration]
    if len(beats) < 3:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": f"Only {len(beats)} beat(s) detected; insufficient for synced cuts.",
        }

    diffs = np.diff(np.array(beats, dtype=np.float64))
    median_dt = float(np.median(diffs)) if len(diffs) > 0 else 0.0
    std_dt = float(np.std(diffs)) if len(diffs) > 0 else 999.0
    cv = std_dt / median_dt if median_dt > 0 else 999.0

    # Check onset contrast at detected beat frames
    valid_frames = [int(f) for f in beat_frames if 0 <= int(f) < len(onset_env)]
    beat_strength_ratio = (
        float(np.mean(onset_env[valid_frames])) / max(1e-6, onset_mean)
        if valid_frames
        else 0.0
    )

    if median_dt < 0.25 or median_dt > 2.0 or cv > 0.35 or beat_strength_ratio < 1.25:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Detected rhythm is too irregular or weak for reliable beat synchronization.",
        }

    raw_tempo = float(np.atleast_1d(tempo)[0]) if tempo is not None else 0.0
    interval_bpm = 60.0 / median_dt if median_dt > 0 else 0.0
    chosen_bpm = raw_tempo if 30.0 <= raw_tempo <= 240.0 else interval_bpm
    if chosen_bpm < 30.0 or chosen_bpm > 240.0:
        return {
            "success": True,
            "analysisVersion": ANALYSIS_VERSION,
            "reliable": False,
            "duration": round(duration, 3),
            "beats": [],
            "reason": "Estimated tempo outside supported 30-240 BPM range.",
        }

    confidence = max(0.1, min(1.0, (1.0 - min(0.8, cv)) * min(1.2, beat_strength_ratio / 2.0)))

    return {
        "success": True,
        "analysisVersion": ANALYSIS_VERSION,
        "reliable": True,
        "tempoBpm": round(chosen_bpm, 1),
        "confidence": round(confidence, 3),
        "duration": round(duration, 3),
        "beats": beats,
        "reason": f"Detected {len(beats)} beats at ~{round(chosen_bpm, 1)} BPM via librosa.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Isolated librosa beat analyzer for AgentCut.")
    parser.add_argument("--audio", required=True, help="Path to local WAV/audio file.")
    args = parser.parse_args()
    result = analyze_beats(args.audio)
    sys.stdout.write(json.dumps(result) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
