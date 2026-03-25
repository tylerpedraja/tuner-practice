const AUDIO_CONFIG = {
  fftSize: 2048,
  minFrequency: 120,
  maxFrequency: 1100,
  noiseGate: 0.012,
  noiseGateSmoothingAlpha: 0.18,
  pitchHysteresisHz: 25,
};

const DIFFICULTY_MULTIPLIER = 2;
const DIFFICULTY_TOLERANCE = {
  "easy-1": 30,
  "easy-2": 26,
  "easy-3": 22,
  "easy-4": 18,
  "easy-5": 14,
  "medium-1": 12,
  "medium-2": 10,
  "medium-3": 8,
  "medium-4": 6,
  "medium-5": 5,
  "hard-1": 4.5,
  "hard-2": 4,
  "hard-3": 3.5,
  "hard-4": 3,
  "hard-5": 2.5,
};

const DIFFICULTY_LABEL_PREFIX = {
  "easy-1": "Easy 1",
  "easy-2": "Easy 2",
  "easy-3": "Easy 3",
  "easy-4": "Easy 4",
  "easy-5": "Easy 5",
  "medium-1": "Medium 1",
  "medium-2": "Medium 2",
  "medium-3": "Medium 3",
  "medium-4": "Medium 4",
  "medium-5": "Medium 5",
  "hard-1": "Hard 1",
  "hard-2": "Hard 2",
  "hard-3": "Hard 3",
  "hard-4": "Hard 4",
  "hard-5": "Hard 5",
};

const IN_TUNE_COLOR = "#58d67b";
const OUT_OF_TUNE_COLOR = "#e14b4b";

// closeness: 0 = very out of tune, 1 = just outside tolerance
// Color varies through reds: stays clearly out-of-tune (not green)
// isSharp: true for sharp (red toward warm), false for flat (red toward cool)
function getOutOfTuneColor(closeness, isSharp) {
  // Start: red #e14b4b
  // Sharp end: warm red-orange #ff5555
  // Flat end: cool red-purple #c44488
  const t = closeness; // 0=very out of tune, 1=just outside tolerance
  
  if (isSharp) {
    // Warm: red #e14b4b → light red-orange #ff5555
    return `rgb(${Math.round(225 + 30 * t)}, ${Math.round(75 + 5 * t)}, ${Math.round(75 + 5 * t)})`;
  } else {
    // Cool: red #e14b4b → red-purple #c44488
    return `rgb(${Math.round(225 - 20 * t)}, ${Math.round(75 - 10 * t)}, ${Math.round(75 + 20 * t)})`;
  }
}

const TUNING_JUDGMENT_CONFIG = {
  // How far pitch must move before we consider it a different note attempt.
  stateChangeDelayMs: 60,
};

const SMOOTHING_CONFIG = {
  alphaStable: 0.8,
  alphaTransition: 0.85,
  transitionSemitones: 0.5,
};



const startButton = document.getElementById("startButton");
const difficultySelect = document.getElementById("difficultySelect");

const feedbackCard = document.getElementById("feedbackCard");
const tuneStatus = document.getElementById("tuneStatus");
const centsDisplay = document.getElementById("centsDisplay");
const noteDisplay = document.getElementById("noteDisplay");
const freqDisplay = document.getElementById("freqDisplay");
const sideTuningIndicator = document.getElementById("sideTuningIndicator");
const sideTuningFill = document.getElementById("sideTuningFill");

let audioContext;
let analyser;
let source;
let timeDomainBuffer;
let animationFrameId;
let smoothedMidi = null;
let lockedMidi = null;
let lastDetectedHz = null;
let stabilizedTuningState = null;
let pendingTuningState = null;
let pendingTuningSinceMs = 0;
let smoothedRms = 0;

initializeDifficultyLabels();

startButton.addEventListener("click", async () => {
  if (audioContext) {
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        latency: 0,
      },
    });

    // On iOS Safari the OS-level voice-processing unit can persist even when
    // the constraints above are set.  Re-applying them directly on the track
    // is the most reliable way to force raw microphone input on iPhone.
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      try {
        await audioTrack.applyConstraints({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        });
      } catch (_) {
        // applyConstraints is best-effort; proceed regardless.
      }
    }

    audioContext = new AudioContext({ sampleRate: 44100, latencyHint: "interactive" });
    source = audioContext.createMediaStreamSource(stream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = AUDIO_CONFIG.fftSize;
    analyser.smoothingTimeConstant = 0.06;
    source.connect(analyser);

    timeDomainBuffer = new Float32Array(analyser.fftSize);

    startButton.textContent = "Microphone Active";
    startButton.disabled = true;
    startButton.style.opacity = "0.7";

    runPitchLoop();
  } catch (error) {
    tuneStatus.textContent = "Microphone permission denied or unavailable";
    console.error(error);
  }
});

function runPitchLoop() {
  analyser.getFloatTimeDomainData(timeDomainBuffer);

  const rms = getSmoothedRms(calculateRMS(timeDomainBuffer));
  const gate = AUDIO_CONFIG.noiseGate;

  if (rms < gate) {
    // Below noise gate: hold the last locked note, or show idle if no lock yet
    if (lockedMidi === null) {
      setIdleFeedback("Listening...");
    } else if (lastDetectedHz !== null) {
      // Use last detected pitch for real-time feedback, but locked MIDI for note name
      renderPitchFeedback(lastDetectedHz, lockedMidi);
    }
  } else {
    const pitch = detectPitchAutocorrelation(timeDomainBuffer, audioContext.sampleRate);
    if (pitch) {
      const smoothedFrequency = getSmoothedFrequency(pitch);
      lastDetectedHz = smoothedFrequency;
      const currentMidi = frequencyToMidi(smoothedFrequency);
      
      // Always update the locked pitch to current note (no hysteresis)
      // Only "hold" happens when below noise gate
      lockedMidi = Math.round(currentMidi);
      
      renderPitchFeedback(smoothedFrequency, lockedMidi);
    } else if (lockedMidi === null) {
      setIdleFeedback("Listening...");
    }
  }

  animationFrameId = requestAnimationFrame(runPitchLoop);
}

function setIdleFeedback(statusText) {
  tuneStatus.textContent = statusText;
  centsDisplay.textContent = "-- cents";
  noteDisplay.textContent = "--";
  freqDisplay.textContent = "-- Hz";
  feedbackCard.style.background = "#f8faf7";
  sideTuningIndicator.classList.add("hidden");
  resetTuningStateStabilizer();
}

function renderPitchFeedback(frequency, lockedMidi) {
  const now = performance.now();
  const targetFrequency = midiToFrequency(lockedMidi);
  const cents = 1200 * Math.log2(frequency / targetFrequency);

  const tolerance = getToleranceForDifficulty(difficultySelect.value);
  const absCents = Math.abs(cents);
  const rawInTune = absCents <= tolerance;
  const stabilizedInTune = getStabilizedInTune(rawInTune, now);

  let statusText = "In tune";
  let cardBackground;

  // t=1 → very out of tune  (tiny sliver at edge, red)
  // t=0 → just outside tolerance (color fills almost entire card, but still red family)
  const over = Math.min(Math.max(absCents - tolerance, 0), 50);
  const t = over / 50;
  const closeness = 1 - t;
  const isSharp = cents > 0;

  if (stabilizedInTune) {
    statusText = "In tune";
    cardBackground = IN_TUNE_COLOR;
  } else if (isSharp) {
    statusText = "Sharp";
    const col = getOutOfTuneColor(closeness, true);
    // white region shrinks from 90% → 10% as you approach tolerance
    const stop = Math.round(10 + 80 * t);
    cardBackground = `linear-gradient(to right, #f8faf7 ${stop}%, ${col} 100%)`;
  } else {
    statusText = "Flat";
    const col = getOutOfTuneColor(closeness, false);
    // color region grows from 10% → 90% as you approach tolerance
    const stop = Math.round(90 - 80 * t);
    cardBackground = `linear-gradient(to right, ${col} 0%, #f8faf7 ${stop}%)`;
  }

  tuneStatus.textContent = statusText;
  centsDisplay.textContent = `${cents >= 0 ? "+" : ""}${cents.toFixed(1)} cents`;
  noteDisplay.textContent = midiToNoteName(lockedMidi);
  freqDisplay.textContent = `${frequency.toFixed(2)} Hz`;
  feedbackCard.style.background = cardBackground;

  if (stabilizedInTune) {
    sideTuningIndicator.classList.add("hidden");
  } else {
    const overTolerance = absCents - tolerance;
    const severity = Math.min(1, overTolerance / 40);
    const direction = cents > 0 ? 1 : -1;
    const offsetPercent = severity * 46;
    const fillPosition = 50 + direction * offsetPercent;

    sideTuningIndicator.classList.remove("hidden");
    sideTuningFill.style.left = `${fillPosition}%`;
    sideTuningFill.style.backgroundColor = getOutOfTuneColor(closeness, isSharp);
  }
}

function getStabilizedInTune(rawInTune, now) {
  if (stabilizedTuningState === null) {
    stabilizedTuningState = true;
    pendingTuningState = rawInTune ? null : false;
    pendingTuningSinceMs = now;
    return true;
  }

  if (rawInTune === stabilizedTuningState) {
    pendingTuningState = null;
    return stabilizedTuningState;
  }

  if (pendingTuningState !== rawInTune) {
    pendingTuningState = rawInTune;
    pendingTuningSinceMs = now;
    return stabilizedTuningState;
  }

  if (now - pendingTuningSinceMs >= TUNING_JUDGMENT_CONFIG.stateChangeDelayMs) {
    stabilizedTuningState = rawInTune;
    pendingTuningState = null;
  }

  return stabilizedTuningState;
}

function resetTuningStateStabilizer() {
  stabilizedTuningState = null;
  pendingTuningState = null;
  pendingTuningSinceMs = 0;
}

function getToleranceForDifficulty(difficultyKey) {
  return DIFFICULTY_TOLERANCE[difficultyKey] * DIFFICULTY_MULTIPLIER;
}

function initializeDifficultyLabels() {
  const options = difficultySelect.options;
  for (let i = 0; i < options.length; i += 1) {
    const option = options[i];
    const key = option.value;
    if (!DIFFICULTY_TOLERANCE[key] || !DIFFICULTY_LABEL_PREFIX[key]) {
      continue;
    }

    const multipliedTolerance = getToleranceForDifficulty(key);
    option.textContent = `${DIFFICULTY_LABEL_PREFIX[key]} (±${formatTolerance(multipliedTolerance)} cents)`;
  }
}

function formatTolerance(value) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function getSmoothedRms(currentRms) {
  if (smoothedRms === 0) {
    smoothedRms = currentRms;
    return smoothedRms;
  }

  smoothedRms += AUDIO_CONFIG.noiseGateSmoothingAlpha * (currentRms - smoothedRms);
  return smoothedRms;
}

function getSmoothedFrequency(rawFrequency) {
  const rawMidi = frequencyToMidi(rawFrequency);

  if (smoothedMidi === null) {
    smoothedMidi = rawMidi;
    return rawFrequency;
  }

  const delta = rawMidi - smoothedMidi;
  const alpha =
    Math.abs(delta) > SMOOTHING_CONFIG.transitionSemitones
      ? SMOOTHING_CONFIG.alphaTransition
      : SMOOTHING_CONFIG.alphaStable;

  smoothedMidi += delta * alpha;
  return midiToFrequency(smoothedMidi);
}

function calculateRMS(buffer) {
  let sumSquares = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const value = buffer[i];
    sumSquares += value * value;
  }
  return Math.sqrt(sumSquares / buffer.length);
}

function detectPitchAutocorrelation(buffer, sampleRate) {
  const size = buffer.length;
  const minLag = Math.floor(sampleRate / AUDIO_CONFIG.maxFrequency);
  const maxLag = Math.floor(sampleRate / AUDIO_CONFIG.minFrequency);

  let bestLag = -1;
  let bestCorrelation = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let correlation = 0;

    for (let i = 0; i < size - lag; i += 1) {
      correlation += buffer[i] * buffer[i + lag];
    }

    if (correlation > bestCorrelation) {
      bestCorrelation = correlation;
      bestLag = lag;
    }
  }

  if (bestLag === -1 || bestCorrelation < 3) {
    return null;
  }

  let left = bestLag - 1;
  let right = bestLag + 1;

  if (left < minLag || right > maxLag) {
    return sampleRate / bestLag;
  }

  const c0 = computeCorrelationForLag(buffer, left);
  const c1 = computeCorrelationForLag(buffer, bestLag);
  const c2 = computeCorrelationForLag(buffer, right);

  const denominator = 2 * (2 * c1 - c0 - c2);
  const delta = denominator !== 0 ? (c2 - c0) / denominator : 0;

  const refinedLag = bestLag + delta;
  return sampleRate / refinedLag;
}

function computeCorrelationForLag(buffer, lag) {
  let correlation = 0;
  for (let i = 0; i < buffer.length - lag; i += 1) {
    correlation += buffer[i] * buffer[i + lag];
  }
  return correlation;
}

function frequencyToMidi(frequency) {
  return 69 + 12 * Math.log2(frequency / 440);
}

function midiToFrequency(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function midiToNoteName(midi) {
  const notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const index = ((midi % 12) + 12) % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `${notes[index]}${octave}`;
}

function shadeOrange(absCents, tolerance) {
  const over = Math.max(0, absCents - tolerance);
  const ratio = Math.min(1, over / 40);
  const saturation = 70 + ratio * 20;
  const lightness = 86 - ratio * 40;
  return `hsl(30, ${saturation}%, ${lightness}%)`;
}

function shadeBlue(absCents, tolerance) {
  const over = Math.max(0, absCents - tolerance);
  const ratio = Math.min(1, over / 40);
  const saturation = 62 + ratio * 25;
  const lightness = 88 - ratio * 40;
  return `hsl(208, ${saturation}%, ${lightness}%)`;
}

window.addEventListener("beforeunload", () => {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
  }
  if (audioContext) {
    audioContext.close();
  }
});
