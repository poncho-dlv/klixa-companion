// Outils audio purs des sous-titres : découpe en fenêtres, heure d'arrivée des échantillons, lecture de WAV.
import { SAMPLE_RATE } from './contracts.js';

/**
 * Découpe un flux en fenêtres de taille fixe, en gardant le reste pour l'appel suivant.
 * @param {number} size taille d'une fenêtre, en échantillons
 */
export function createWindower(size) {
  let rest = new Float32Array(0);
  return {
    /**
     * @param {Float32Array} samples
     * @returns {Float32Array[]} fenêtres complètes, dans l'ordre
     */
    push(samples) {
      const joined = new Float32Array(rest.length + samples.length);
      joined.set(rest);
      joined.set(samples, rest.length);
      const windows = [];
      let offset = 0;
      for (; offset + size <= joined.length; offset += size) windows.push(joined.slice(offset, offset + size));
      rest = joined.slice(offset);
      return windows;
    }
  };
}

/** Met bout à bout des fenêtres. */
export function concatSamples(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const joined = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

/**
 * Où couper un son trop long : au milieu du dixième de seconde le plus calme entre deux bornes,
 * donc de préférence dans une respiration plutôt qu'au milieu d'un mot.
 * @param {Float32Array} samples
 * @param {number} from première position permise
 * @param {number} to dernière position permise
 * @param {number} [sampleRate]
 * @returns {number} position de coupe, entre `from` et `to`
 */
export function quietestCut(samples, from, to, sampleRate = SAMPLE_RATE) {
  const frame = Math.round(sampleRate / 10);
  const step = Math.round(sampleRate / 100);
  const last = Math.min(to, samples.length) - frame;
  if (last <= from) return Math.max(0, Math.min(samples.length, Math.round((from + to) / 2)));
  let best = from;
  let bestEnergy = Infinity;
  for (let offset = from; offset <= last; offset += step) {
    let energy = 0;
    for (let index = offset; index < offset + frame; index++) energy += samples[index] * samples[index];
    if (energy < bestEnergy) {
      bestEnergy = energy;
      best = offset;
    }
  }
  return best + Math.round(frame / 2);
}

/**
 * Retient à quelle heure chaque position du flux est arrivée, pour mesurer le retard d'un texte
 * sur la parole. Garde une minute de repères.
 */
export function createArrivalClock(sampleRate = SAMPLE_RATE) {
  /** @type {{ position: number, at: number }[]} */
  let marks = [];
  return {
    /** @param {number} position échantillons reçus jusqu'ici @param {number} at heure, en ms */
    mark(position, at) {
      marks.push({ position, at });
      const oldest = position - 60 * sampleRate;
      if (marks.length > 4096) marks = marks.filter((entry) => entry.position >= oldest);
    },
    /**
     * Heure d'arrivée de la position donnée : celle du premier repère qui la couvre.
     * @param {number} position
     * @returns {number|null}
     */
    arrivedAt(position) {
      const found = marks.find((entry) => entry.position >= position);
      return found ? found.at : marks.at(-1)?.at ?? null;
    }
  };
}

/** Position dans le flux, en millisecondes. */
export function samplesToMs(samples, sampleRate = SAMPLE_RATE) {
  return Math.round((samples / sampleRate) * 1000);
}

/**
 * Rééchantillonne par interpolation linéaire. Suffisant pour un fichier d'essai ; la capture
 * du micro, elle, demande directement 16 kHz au navigateur.
 */
export function resampleLinear(samples, fromRate, toRate = SAMPLE_RATE) {
  if (fromRate === toRate) return samples;
  const length = Math.floor((samples.length * toRate) / fromRate);
  const output = new Float32Array(length);
  const step = fromRate / toRate;
  for (let index = 0; index < length; index++) {
    const position = index * step;
    const left = Math.floor(position);
    const right = Math.min(left + 1, samples.length - 1);
    output[index] = samples[left] + (samples[right] - samples[left]) * (position - left);
  }
  return output;
}

function findChunk(buffer, id, from) {
  let offset = from;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32LE(offset + 4);
    if (buffer.toString('ascii', offset, offset + 4) === id) return { start: offset + 8, size };
    offset += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Lit un WAV PCM 16 bits ou flottant 32 bits et le ramène en mono 16 kHz.
 * @param {Buffer} buffer
 * @returns {Float32Array}
 */
export function decodeWav(buffer) {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Fichier WAV attendu');
  }
  const format = findChunk(buffer, 'fmt ', 12);
  const data = findChunk(buffer, 'data', 12);
  if (!format || !data) throw new Error('WAV illisible : bloc fmt ou data absent');
  const encoding = buffer.readUInt16LE(format.start);
  const channels = buffer.readUInt16LE(format.start + 2);
  const sampleRate = buffer.readUInt32LE(format.start + 4);
  const bits = buffer.readUInt16LE(format.start + 14);
  const isFloat = encoding === 3 && bits === 32;
  if (!isFloat && !(encoding === 1 && bits === 16)) throw new Error(`WAV non géré (codage ${encoding}, ${bits} bits)`);
  const bytes = bits / 8;
  const end = Math.min(buffer.length, data.start + data.size);
  const frames = Math.floor((end - data.start) / (bytes * channels));
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel++) {
      const at = data.start + (frame * channels + channel) * bytes;
      sum += isFloat ? buffer.readFloatLE(at) : buffer.readInt16LE(at) / 32768;
    }
    mono[frame] = sum / channels;
  }
  return resampleLinear(mono, sampleRate);
}
