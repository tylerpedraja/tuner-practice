const AUDIO_CONFIG = {
  fftSize: 2048,
  minFrequency: 120,
  maxFrequency: 1100,
  noiseGate: 0.012,
  noiseGateSmoothingAlpha: 0.18,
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

const TUNING_JUDGMENT_CONFIG = {
  // Shared transition delay for UI and scoring state changes.
  stateChangeDelayMs: 180,
};

const SMOOTHING_CONFIG = {
  alphaStable: 0.22,
  alphaTransition: 0.5,
  transitionSemitones: 0.9,
};

const PRACTICE_DIFFICULTY_ORDER = [
  "easy-1",
  "easy-2",
  "easy-3",
  "easy-4",
  "easy-5",
  "medium-1",
  "medium-2",
  "medium-3",
  "medium-4",
  "medium-5",
  "hard-1",
  "hard-2",
  "hard-3",
  "hard-4",
  "hard-5",
];

const PRACTICE_CONFIG = {
  // How far pitch must move before we consider it a different note attempt.
  noteChangeSemitones: 0.8,
  // Frames needed to confirm a pitch change before switching note attempts.
  pitchConfirmationFrames: 3,
  // Silence window before ending the current note attempt.
  noteSilenceMs: 420,
  // Minimum stable time before counting a note as a real attempt.
  settleMs: 50,
  // Fraction of in-tune samples needed for a note to pass before fail-over rules.
  notePassRatio: 0.6,
  // Round score required to advance difficulty.
  passScore: 90,
};

const ADAPTIVE_TIMING_CONFIG = {
  enabled: true,
  historySize: 8,
  settleFactor: 0.28,
  silenceFactor: 0.72,
  minSettleMs: 25,
  maxSettleMs: 90,
  minSilenceMs: 90,
  maxSilenceMs: 280,
};

const VOICE_CONFIG = {
  evaluateWord: "done",
  restartDelayMs: 250,
};

const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;

const startButton = document.getElementById("startButton");
const difficultySelect = document.getElementById("difficultySelect");
const practiceModeButton = document.getElementById("practiceModeButton");
const evaluateButton = document.getElementById("evaluateButton");

const feedbackCard = document.getElementById("feedbackCard");
const practiceStatus = document.getElementById("practiceStatus");
const tuneStatus = document.getElementById("tuneStatus");
const centsDisplay = document.getElementById("centsDisplay");
const noteDisplay = document.getElementById("noteDisplay");
const freqDisplay = document.getElementById("freqDisplay");
const sideTuningIndicator = document.getElementById("sideTuningIndicator");
const sideTuningFill = document.getElementById("sideTuningFill");
const evaluationPopup = document.getElementById("evaluationPopup");
const evaluationPopupIcon = document.getElementById("evaluationPopupIcon");
const evaluationPopupText = document.getElementById("evaluationPopupText");

let audioContext;
let analyser;
let source;
let timeDomainBuffer;
let animationFrameId;
let smoothedMidi = null;
let hasLockedPitch = false;
let practiceModeEnabled = false;
let practiceDifficultyIndex = 0;
let practiceResults = [];
let currentPracticeNote = null;
let pendingPracticeNote = null;
let stabilizedTuningState = null;
let pendingTuningState = null;
let pendingTuningSinceMs = 0;
let speechRecognition = null;
let speechRecognitionRunning = false;
let speechRecognitionStopRequested = false;
let evaluationPopupTimeoutId;
let recentCountedDurationsMs = [];
let smoothedRms = 0;
let pendingChangeMidi = null;
let pitchChangeCounter = 0;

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
        latency: 0,
      },
    });

    audioContext = new AudioContext({ latencyHint: "interactive" });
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

practiceModeButton.addEventListener("click", () => {
  if (practiceModeEnabled) {
    stopPracticeMode();
    return;
  }

  startPracticeMode();
});

evaluateButton.addEventListener("click", () => {
  if (!practiceModeEnabled) {
    return;
  }

  finalizeCurrentPracticeNote();

  if (practiceResults.length === 0) {
    practiceStatus.textContent = "No notes captured yet. Play a few notes, then click \"done\".";
    return;
  }

  const passedNotes = practiceResults.filter((value) => value).length;
  const score = (passedNotes / practiceResults.length) * 100;
  const scoreText = `${passedNotes}/${practiceResults.length} (${score.toFixed(0)}%)`;

  if (score >= PRACTICE_CONFIG.passScore) {
    showEvaluationPopup(true);
    if (practiceDifficultyIndex < PRACTICE_DIFFICULTY_ORDER.length - 1) {
      practiceDifficultyIndex += 1;
      applyPracticeDifficulty();
      practiceStatus.textContent = `Pass ${scoreText}. Promoted to ${currentDifficultyLabel()}.`;
    } else {
      practiceStatus.textContent = `Pass ${scoreText}. Max difficulty cleared.`;
    }
  } else {
    showEvaluationPopup(false);
    practiceStatus.textContent = `Score ${scoreText}. Repeat ${currentDifficultyLabel()}.`;
  }

  resetPracticeRound();
});

function runPitchLoop() {
  analyser.getFloatTimeDomainData(timeDomainBuffer);
  const now = performance.now();

  const rms = getSmoothedRms(calculateRMS(timeDomainBuffer));
  const gate = AUDIO_CONFIG.noiseGate;

  if (rms < gate) {
    maybeFinalizePracticeNoteBySilence(now);
    if (!hasLockedPitch) {
      setIdleFeedback("Listening...");
    } else {
      tuneStatus.textContent = "Hold";
    }
  } else {
    const pitch = detectPitchAutocorrelation(timeDomainBuffer, audioContext.sampleRate);
    if (pitch) {
      const smoothedFrequency = getSmoothedFrequency(pitch);
      const feedback = renderPitchFeedback(smoothedFrequency);
      recordPracticeSample(feedback, now);
      hasLockedPitch = true;
    } else {
      maybeFinalizePracticeNoteBySilence(now);
      if (!hasLockedPitch) {
        setIdleFeedback("Listening...");
      } else {
        tuneStatus.textContent = "Hold";
      }
    }
  }

  animationFrameId = requestAnimationFrame(runPitchLoop);
}

function setIdleFeedback(statusText) {
  tuneStatus.textContent = statusText;
  centsDisplay.textContent = "-- cents";
  noteDisplay.textContent = "--";
  freqDisplay.textContent = "-- Hz";
  feedbackCard.style.backgroundColor = "#f8faf7";
  sideTuningIndicator.classList.add("hidden");
  resetTuningStateStabilizer();
}

function renderPitchFeedback(frequency) {
  const now = performance.now();
  const midi = frequencyToMidi(frequency);
  const roundedMidi = Math.round(midi);
  const targetFrequency = midiToFrequency(roundedMidi);
  const cents = 1200 * Math.log2(frequency / targetFrequency);

  const tolerance = getToleranceForDifficulty(difficultySelect.value);
  const absCents = Math.abs(cents);
  const rawInTune = absCents <= tolerance;
  const stabilizedInTune = getStabilizedInTune(rawInTune, now);

  let statusText = "In tune";
  let color = IN_TUNE_COLOR;

  if (stabilizedInTune) {
    statusText = "In tune";
    color = IN_TUNE_COLOR;
  } else if (cents > 0) {
    statusText = "Sharp";
    color = OUT_OF_TUNE_COLOR;
  } else {
    statusText = "Flat";
    color = OUT_OF_TUNE_COLOR;
  }

  tuneStatus.textContent = statusText;
  centsDisplay.textContent = `${cents >= 0 ? "+" : ""}${cents.toFixed(1)} cents`;
  noteDisplay.textContent = midiToNoteName(roundedMidi);
  freqDisplay.textContent = `${frequency.toFixed(2)} Hz`;
  feedbackCard.style.backgroundColor = color;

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
    sideTuningFill.style.backgroundColor = color;
  }

  return {
    roundedMidi,
    inTune: stabilizedInTune,
    timestamp: now,
  };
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

function startPracticeMode() {
  practiceModeEnabled = true;
  practiceDifficultyIndex = 0;
  applyPracticeDifficulty();
  difficultySelect.disabled = true;
  resetPracticeRound();
  resetAdaptiveTimingHistory();
  practiceStatus.textContent = `Practice mode active at ${currentDifficultyLabel()}. Play notes, then click "done".`;
  practiceModeButton.textContent = "Stop Practice Mode";
  evaluateButton.disabled = false;
  startVoiceCommandListening();
}

function stopPracticeMode() {
  practiceModeEnabled = false;
  difficultySelect.disabled = false;
  resetPracticeRound();
  resetAdaptiveTimingHistory();
  practiceStatus.textContent = "Practice mode off";
  practiceModeButton.textContent = "Start Practice Mode";
  evaluateButton.disabled = true;
  stopVoiceCommandListening();
  hideEvaluationPopup();
}

function showEvaluationPopup(isPass) {
  if (!evaluationPopup) {
    return;
  }

  if (evaluationPopupTimeoutId) {
    clearTimeout(evaluationPopupTimeoutId);
  }

  evaluationPopup.classList.remove("hidden", "fail");
  if (isPass) {
    evaluationPopupIcon.textContent = "✓";
    evaluationPopupText.textContent = "pass";
  } else {
    evaluationPopup.classList.add("fail");
    evaluationPopupIcon.textContent = "✕";
    evaluationPopupText.textContent = "fail";
  }

  evaluationPopupTimeoutId = setTimeout(() => {
    hideEvaluationPopup();
  }, 1500);
}

function hideEvaluationPopup() {
  if (!evaluationPopup) {
    return;
  }

  evaluationPopup.classList.add("hidden");
}

function initializeVoiceRecognition() {
  if (!SpeechRecognitionApi || speechRecognition) {
    return;
  }

  speechRecognition = new SpeechRecognitionApi();
  speechRecognition.lang = "en-US";
  speechRecognition.continuous = true;
  speechRecognition.interimResults = false;

  speechRecognition.addEventListener("start", () => {
    speechRecognitionRunning = true;
  });

  speechRecognition.addEventListener("end", () => {
    speechRecognitionRunning = false;
    if (practiceModeEnabled && !speechRecognitionStopRequested) {
      setTimeout(() => {
        startVoiceCommandListening();
      }, VOICE_CONFIG.restartDelayMs);
    }
  });

  speechRecognition.addEventListener("result", (event) => {
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      if (!event.results[i].isFinal) {
        continue;
      }
      const transcript = event.results[i][0].transcript.toLowerCase();
      if (hasEvaluateWord(transcript)) {
        evaluateButton.click();
        break;
      }
    }
  });

  speechRecognition.addEventListener("error", (event) => {
    // Ignore transient recognition errors; end handler will restart when appropriate.
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      speechRecognitionStopRequested = true;
    }
  });
}

function hasEvaluateWord(transcript) {
  const escapedWord = VOICE_CONFIG.evaluateWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`\\b${escapedWord}\\b`, "i");
  return matcher.test(transcript);
}

function startVoiceCommandListening() {
  if (!practiceModeEnabled) {
    return;
  }

  initializeVoiceRecognition();
  if (!speechRecognition || speechRecognitionRunning) {
    return;
  }

  speechRecognitionStopRequested = false;
  try {
    speechRecognition.start();
  } catch {
    // Ignore invalid state/start conflicts; end handler retries when needed.
  }
}

function stopVoiceCommandListening() {
  if (!speechRecognition) {
    return;
  }

  speechRecognitionStopRequested = true;
  if (!speechRecognitionRunning) {
    return;
  }

  try {
    speechRecognition.stop();
  } catch {
    // Ignore stop conflicts.
  }
}

function applyPracticeDifficulty() {
  difficultySelect.value = PRACTICE_DIFFICULTY_ORDER[practiceDifficultyIndex];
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

function currentDifficultyLabel() {
  return difficultySelect.options[difficultySelect.selectedIndex].textContent;
}

function resetPracticeRound() {
  practiceResults = [];
  currentPracticeNote = null;
  pendingPracticeNote = null;
  pendingChangeMidi = null;
  pitchChangeCounter = 0;
}

function resetAdaptiveTimingHistory() {
  recentCountedDurationsMs = [];
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function medianValue(values) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function getActiveTiming() {
  if (!ADAPTIVE_TIMING_CONFIG.enabled || recentCountedDurationsMs.length === 0) {
    return {
      settleMs: PRACTICE_CONFIG.settleMs,
      noteSilenceMs: PRACTICE_CONFIG.noteSilenceMs,
    };
  }

  const recentMedian = medianValue(recentCountedDurationsMs);
  if (!recentMedian) {
    return {
      settleMs: PRACTICE_CONFIG.settleMs,
      noteSilenceMs: PRACTICE_CONFIG.noteSilenceMs,
    };
  }

  return {
    settleMs: clampNumber(
      Math.round(recentMedian * ADAPTIVE_TIMING_CONFIG.settleFactor),
      ADAPTIVE_TIMING_CONFIG.minSettleMs,
      ADAPTIVE_TIMING_CONFIG.maxSettleMs
    ),
    noteSilenceMs: clampNumber(
      Math.round(recentMedian * ADAPTIVE_TIMING_CONFIG.silenceFactor),
      ADAPTIVE_TIMING_CONFIG.minSilenceMs,
      ADAPTIVE_TIMING_CONFIG.maxSilenceMs
    ),
  };
}

function rememberCountedDuration(durationMs) {
  recentCountedDurationsMs.push(durationMs);
  if (recentCountedDurationsMs.length > ADAPTIVE_TIMING_CONFIG.historySize) {
    recentCountedDurationsMs.shift();
  }
}

function recordPracticeSample(feedback, now) {
  if (!practiceModeEnabled) {
    return;
  }

  const activeTiming = getActiveTiming();

  if (!currentPracticeNote) {
    updatePendingPracticeNote(feedback, now);
    if (pendingPracticeNote && now - pendingPracticeNote.firstSeenAt >= activeTiming.settleMs) {
      currentPracticeNote = createPracticeNoteFromPending(pendingPracticeNote);
      pendingPracticeNote = null;
      pendingChangeMidi = null;
      pitchChangeCounter = 0;
    }
    return;
  }

  const noteDelta = Math.abs(feedback.roundedMidi - currentPracticeNote.midi);
  if (noteDelta < PRACTICE_CONFIG.noteChangeSemitones) {
    pendingPracticeNote = null;
    pendingChangeMidi = null;
    pitchChangeCounter = 0;
    currentPracticeNote.totalSamples += 1;
    if (feedback.inTune) {
      currentPracticeNote.inTuneSamples += 1;
    } else {
      currentPracticeNote.outOfTuneSeen = true;
    }
    currentPracticeNote.lastSeenAt = now;
    return;
  }

  if (pendingChangeMidi !== feedback.roundedMidi) {
    pendingChangeMidi = feedback.roundedMidi;
    pitchChangeCounter = 1;
    pendingPracticeNote = null;
    return;
  }

  pitchChangeCounter += 1;
  if (pitchChangeCounter < PRACTICE_CONFIG.pitchConfirmationFrames) {
    return;
  }

  updatePendingPracticeNote(feedback, now);
  if (pendingPracticeNote && now - pendingPracticeNote.firstSeenAt >= activeTiming.settleMs) {
    finalizeCurrentPracticeNote();
    currentPracticeNote = createPracticeNoteFromPending(pendingPracticeNote);
    pendingPracticeNote = null;
    pendingChangeMidi = null;
    pitchChangeCounter = 0;
  }
}

function updatePendingPracticeNote(feedback, now) {
  if (!pendingPracticeNote || pendingPracticeNote.midi !== feedback.roundedMidi) {
    pendingPracticeNote = {
      midi: feedback.roundedMidi,
      totalSamples: 1,
      inTuneSamples: feedback.inTune ? 1 : 0,
      outOfTuneSeen: !feedback.inTune,
      firstSeenAt: now,
      lastSeenAt: now,
    };
    return;
  }

  pendingPracticeNote.totalSamples += 1;
  if (feedback.inTune) {
    pendingPracticeNote.inTuneSamples += 1;
  } else {
    pendingPracticeNote.outOfTuneSeen = true;
  }
  pendingPracticeNote.lastSeenAt = now;
}

function createPracticeNoteFromPending(pending) {
  return {
    midi: pending.midi,
    totalSamples: pending.totalSamples,
    inTuneSamples: pending.inTuneSamples,
    outOfTuneSeen: pending.outOfTuneSeen,
    firstSeenAt: pending.firstSeenAt,
    lastSeenAt: pending.lastSeenAt,
  };
}

function maybeFinalizePracticeNoteBySilence(now) {
  if (!practiceModeEnabled) {
    return;
  }

  const activeTiming = getActiveTiming();

  if (pendingPracticeNote && now - pendingPracticeNote.lastSeenAt >= activeTiming.noteSilenceMs) {
    pendingPracticeNote = null;
    pendingChangeMidi = null;
    pitchChangeCounter = 0;
  }

  if (!currentPracticeNote) {
    return;
  }

  if (now - currentPracticeNote.lastSeenAt >= activeTiming.noteSilenceMs) {
    finalizeCurrentPracticeNote();
  }
}

function finalizeCurrentPracticeNote() {
  if (!currentPracticeNote) {
    return;
  }

  const durationMs = currentPracticeNote.lastSeenAt - currentPracticeNote.firstSeenAt;
  const activeTiming = getActiveTiming();
  const minimumCountedDurationMs = activeTiming.settleMs;

  if (durationMs >= minimumCountedDurationMs) {
    const ratio = currentPracticeNote.inTuneSamples / currentPracticeNote.totalSamples;
    const passed = ratio >= PRACTICE_CONFIG.notePassRatio && !currentPracticeNote.outOfTuneSeen;
    practiceResults.push(passed);
    rememberCountedDuration(durationMs);
  }

  currentPracticeNote = null;
  pendingChangeMidi = null;
  pitchChangeCounter = 0;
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
