export interface BeatAnalysisResult {
  reliable: boolean;
  bpm?: number;
  beats: number[];
  reason: string;
}

/**
 * Computes real RMS onset peaks from a 16-bit signed mono PCM buffer.
 * Never invents beat markers on silence, steady tones without modulation, or empty audio.
 */
export function detectBeatsFromPcm(
  pcm: Int16Array,
  sampleRate = 16000
): BeatAnalysisResult {
  if (!pcm || pcm.length < sampleRate * 1.5 || sampleRate <= 0) {
    return {
      reliable: false,
      beats: [],
      reason: "Soundtrack is too short or unavailable for beat detection."
    };
  }

  const hopSamples = Math.max(160, Math.round(sampleRate * 0.05)); // 50ms windows
  const energies: number[] = [];
  for (let offset = 0; offset + hopSamples <= pcm.length; offset += hopSamples) {
    let sumSq = 0;
    for (let i = 0; i < hopSamples; i++) {
      const s = pcm[offset + i] / 32768;
      sumSq += s * s;
    }
    energies.push(Math.sqrt(sumSq / hopSamples));
  }

  if (energies.length < 16) {
    return {
      reliable: false,
      beats: [],
      reason: "Insufficient rhythmic windows to measure beats."
    };
  }

  const maxEnergy = Math.max(...energies);
  const meanEnergy = energies.reduce((a, b) => a + b, 0) / energies.length;
  if (maxEnergy < 0.01 || meanEnergy < 0.002) {
    return {
      reliable: false,
      beats: [],
      reason: "Soundtrack signal is silent or too faint for beat synchronization."
    };
  }

  // Positive energy flux (onset curve)
  const flux = energies.map((e, i) => (i === 0 ? 0 : Math.max(0, e - energies[i - 1])));
  const meanFlux = flux.reduce((a, b) => a + b, 0) / flux.length;
  const maxFlux = Math.max(...flux);

  if (maxFlux < 0.015 || meanFlux < 0.001) {
    return {
      reliable: false,
      beats: [],
      reason: "Soundtrack lacks distinct rhythmic transients; beat markers not applied."
    };
  }

  const threshold = Math.max(meanFlux * 2.0, maxFlux * 0.4);
  const minBeatSpacingSec = 0.28; // <= 214 BPM max
  const beats: number[] = [];

  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] >= threshold && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1]) {
      const timeSec = Math.round(((i * hopSamples) / sampleRate) * 1000) / 1000;
      if (beats.length === 0 || timeSec - beats[beats.length - 1] >= minBeatSpacingSec) {
        beats.push(timeSec);
      }
    }
  }

  if (beats.length < 3) {
    return {
      reliable: false,
      beats: [],
      reason: `Only ${beats.length} rhythmic peak(s) detected; insufficient for beat-synced cutting.`
    };
  }

  const intervals: number[] = [];
  for (let i = 1; i < beats.length; i++) {
    const dt = beats[i] - beats[i - 1];
    if (dt >= 0.28 && dt <= 1.2) {
      intervals.push(dt);
    }
  }
  const sortedDt = [...intervals].sort((a, b) => a - b);
  const medianDt = sortedDt.length > 0 ? sortedDt[Math.floor(sortedDt.length / 2)] : 0.5;
  const bpm = Math.round(60 / Math.max(0.28, medianDt));

  return {
    reliable: true,
    bpm,
    beats,
    reason: `Measured ${beats.length} acoustic onset peaks (~${bpm} BPM).`
  };
}
