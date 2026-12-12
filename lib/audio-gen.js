'use strict';

/**
 * Generates warm, pleasant polyphonic ambient WAV buffers in-memory
 * so built-in demo audio tracks support HTTP Range seeking and native background playback.
 */
const cache = new Map();

function createChordWav(chords, durationPerChordSec = 4, sampleRate = 22050) {
  const totalSeconds = chords.length * durationPerChordSec;
  const numSamples = Math.floor(totalSeconds * sampleRate);
  const dataSize = numSamples * 2; // 16-bit mono PCM
  const buffer = Buffer.allocUnsafe(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(1, 22);  // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32);  // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  const chordSamples = Math.floor(durationPerChordSec * sampleRate);

  for (let i = 0; i < numSamples; i++) {
    const chordIdx = Math.min(Math.floor(i / chordSamples), chords.length - 1);
    const localSample = i - chordIdx * chordSamples;
    const localTime = localSample / sampleRate;
    const t = i / sampleRate;

    // Smooth fade-in / fade-out envelope per chord
    const fadeIn = Math.min(1, localTime / 0.35);
    const fadeOut = Math.min(1, (durationPerChordSec - localTime) / 0.45);
    const env = fadeIn * fadeOut;

    const freqs = chords[chordIdx];
    let sampleVal = 0;
    for (let f = 0; f < freqs.length; f++) {
      const freq = freqs[f];
      // Fundamental + soft 2nd harmonic + gentle chorus detune
      const wave =
        Math.sin(2 * Math.PI * freq * t) * 0.65 +
        Math.sin(2 * Math.PI * (freq * 1.003) * t) * 0.25 +
        Math.sin(2 * Math.PI * (freq * 2) * t) * 0.1;
      sampleVal += wave;
    }

    // Gentle pulse LFO for lo-fi warmth
    const lfo = 0.85 + 0.15 * Math.sin(2 * Math.PI * 0.5 * t);
    const normalized = (sampleVal / freqs.length) * env * lfo * 0.45;
    const clamped = Math.max(-1, Math.min(1, normalized));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }

  return buffer;
}

const DEMO_TRACKS = {
  'demo-midnight-pad': {
    title: 'Midnight Warmth (Demo Audio)',
    artist: 'SyncTune Studio',
    duration: 24,
    // Fmaj7 -> Em7 -> Dm7 -> Cmaj7 -> Am7 -> G6
    chords: [
      [174.61, 220.0, 261.63, 329.63],
      [164.81, 196.0, 246.94, 293.66],
      [146.83, 174.61, 220.0, 261.63],
      [130.81, 164.81, 196.0, 246.94],
      [220.0, 261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66, 329.63],
    ],
  },
  'demo-rainy-lofi': {
    title: 'Rainy Window Chords (Demo Audio)',
    artist: 'SyncTune Studio',
    duration: 24,
    // Am9 -> Dm9 -> G13 -> Cmaj9 -> Fmaj7 -> E7
    chords: [
      [220.0, 261.63, 329.63, 392.0, 493.88],
      [146.83, 174.61, 220.0, 261.63, 329.63],
      [196.0, 246.94, 293.66, 329.63],
      [130.81, 164.81, 196.0, 246.94, 293.66],
      [174.61, 220.0, 261.63, 329.63],
      [164.81, 207.65, 246.94, 293.66],
    ],
  },
};

function getDemoAudioBuffer(id) {
  const def = DEMO_TRACKS[id];
  if (!def) return null;
  if (!cache.has(id)) {
    cache.set(id, createChordWav(def.chords, 4, 22050));
  }
  return cache.get(id);
}

module.exports = { DEMO_TRACKS, getDemoAudioBuffer };
