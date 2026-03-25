const AUDIO_CONFIG = {
  fftSize: 2048,
  minFrequency: 120,
  maxFrequency: 1100,
  noiseGate: 0.012,
  noiseGateSmoothingAlpha: 0.18,
};

const DIFFICULTY_MULTIPLIER = 2;
const DIFFICULTY_TOLERANCE = {
  "easy-1": 15,
  "easy-2": 13,
  "easy-3": 11,
  "easy-4": 9,
  "easy-5": 7,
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

const SMOOTHING_CONFIG = {
  alphaStable: 0.95,
  alphaTransition: 0.95,
  transitionSemitones: 0.5,
  averageWindowMs: 250,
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
const sideTuningNotchLeft = document.getElementById("sideTuningNotchLeft");
const sideTuningNotchRight = document.getElementById("sideTuningNotchRight");

let audioContext;
let analyser;
let source;
let timeDomainBuffer;
let animationFrameId;
let smoothedMidi = null;
let smoothedRms = 0;
let pitchHistory = [];

initializeDifficultyLabels();

function updateToleranceNotches() {
  const tolerance = getToleranceForDifficulty(difficultySelect.value);
  // Map tolerance (cents) to slider position
  // Slider extends ±46% from center for 50 cents
  const notchOffset = (tolerance / 50) * 46;
  const leftPercent = 50 - notchOffset;
  const rightPercent = 50 + notchOffset;
  
  sideTuningNotchLeft.style.left = `${leftPercent}%`;
  sideTuningNotchRight.style.left = `${rightPercent}%`;
}

updateToleranceNotches();
difficultySelect.addEventListener("change", updateToleranceNotches);

startButton.addEventListener("click", async () => {
  if (audioContext) {
    // Check if stream is still active; if not, reset
    if (!source || source.mediaStream.active === false) {
      audioContext = null;
      source = null;
      analyser = null;
      smoothedMidi = null;
      smoothedRms = 0;
      pitchHistory = [];
      startButton.textContent = "Start Microphone";
      startButton.disabled = false;
      startButton.style.opacity = "1";
      return;
    }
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
    smoothedMidi = null;
    smoothedRms = 0;
    pitchHistory = [];

    startButton.textContent = "Microphone Active";
    startButton.disabled = true;
    startButton.style.opacity = "0.7";

    setIdleFeedback("Listening...");
    runPitchLoop();
  } catch (error) {
    tuneStatus.textContent = "Microphone permission denied or unavailable";
    audioContext = null;
    source = null;
    analyser = null;
    startButton.textContent = "Start Microphone";
    startButton.disabled = false;
    startButton.style.opacity = "1";
    console.error(error);
  }
});

function runPitchLoop() {
  analyser.getFloatTimeDomainData(timeDomainBuffer);

  const rms = getSmoothedRms(calculateRMS(timeDomainBuffer));
  const gate = AUDIO_CONFIG.noiseGate;

  if (rms >= gate) {
    const pitch = detectPitchAutocorrelation(timeDomainBuffer, audioContext.sampleRate);
    if (pitch) {
      const smoothedFrequency = getSmoothedFrequency(pitch);
      const averagedFrequency = getWindowAveragedFrequency(smoothedFrequency, performance.now());
      renderPitchFeedback(averagedFrequency);
    }
  }
  // If rms is below gate or no pitch detected, hold the last pitch display

  animationFrameId = requestAnimationFrame(runPitchLoop);
}

function setIdleFeedback(statusText) {
  tuneStatus.textContent = statusText;
  centsDisplay.textContent = "-- cents";
  noteDisplay.textContent = "--";
  freqDisplay.textContent = "-- Hz";
  feedbackCard.style.background = "#f8faf7";
  sideTuningIndicator.classList.add("hidden");
}

function renderPitchFeedback(frequency) {
  const midi = frequencyToMidi(frequency);
  const roundedMidi = Math.round(midi);
  const targetFrequency = midiToFrequency(roundedMidi);
  const cents = 1200 * Math.log2(frequency / targetFrequency);

  const tolerance = getToleranceForDifficulty(difficultySelect.value);
  const absCents = Math.abs(cents);
  const inTune = absCents <= tolerance;

  // Set card background: green if in tune, red if out
  feedbackCard.style.background = inTune ? IN_TUNE_COLOR : OUT_OF_TUNE_COLOR;

  // Set status text
  tuneStatus.textContent = inTune ? "In tune" : (cents > 0 ? "Sharp" : "Flat");

  // Update frequency displays
  centsDisplay.textContent = `${cents >= 0 ? "+" : ""}${cents.toFixed(1)} cents`;
  noteDisplay.textContent = midiToNoteName(roundedMidi);
  freqDisplay.textContent = `${frequency.toFixed(2)} Hz`;

  // Update slider position from actual cents so it matches status/color logic.
  // 0 cents -> center, +/-50 cents -> about +/-46% from center.
  const rawPosition = 50 + (cents / 50) * 46;
  const fillPosition = Math.max(4, Math.min(96, rawPosition));

  sideTuningIndicator.classList.remove("hidden");
  sideTuningFill.style.left = `${fillPosition}%`;
  sideTuningFill.style.backgroundColor = inTune ? IN_TUNE_COLOR : OUT_OF_TUNE_COLOR;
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

function getWindowAveragedFrequency(currentFrequency, nowMs) {
  const cutoffMs = nowMs - SMOOTHING_CONFIG.averageWindowMs;
  const currentMidi = frequencyToMidi(currentFrequency);

  pitchHistory.push({ timeMs: nowMs, midi: currentMidi });

  while (pitchHistory.length > 0 && pitchHistory[0].timeMs < cutoffMs) {
    pitchHistory.shift();
  }

  if (pitchHistory.length === 0) {
    return currentFrequency;
  }

  let sumMidi = 0;
  for (let i = 0; i < pitchHistory.length; i += 1) {
    sumMidi += pitchHistory[i].midi;
  }

  return midiToFrequency(sumMidi / pitchHistory.length);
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

window.addEventListener("beforeunload", () => {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId);
  }
  if (audioContext) {
    audioContext.close();
  }
});
