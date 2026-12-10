// Calibrage memorise par la fenetre de suivi (localStorage) : il n'est valable que pour
// la version du manifeste sur laquelle il a ete regle. Une mise a jour du compagnon qui
// corrige le manifeste rend l'ancien calibrage caduc : il est ignore (et signale) au lieu
// de masquer durablement la correction dans l'apercu, puis de l'ecraser via « Copier le
// manifeste ».

const FORMAT_VERSION = 2;

/** Empreinte stable (FNV-1a 32 bits, hexadecimal) d'un manifeste normalise. */
export function manifestFingerprint(manifest) {
  const text = JSON.stringify(manifest ?? null);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Serialise un calibrage avec l'empreinte du manifeste d'origine (non calibre). */
export function encodeCalibration(fingerprint, patch) {
  return JSON.stringify({ v: FORMAT_VERSION, base: fingerprint, patch });
}

/**
 * Relit un calibrage memorise. `patch` n'est rendu que s'il a ete regle sur ce manifeste ;
 * `stale` signale un calibrage present mais caduc (manifeste modifie depuis, ou ancien
 * format sans empreinte), a oublier.
 * @returns {{ patch: object | null, stale: boolean }}
 */
export function decodeCalibration(raw, fingerprint) {
  if (raw === null || raw === undefined || raw === '') return { patch: null, stale: false };
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return { patch: null, stale: true };
  }
  const valid = saved && typeof saved === 'object' && saved.v === FORMAT_VERSION
    && saved.base === fingerprint && saved.patch && typeof saved.patch === 'object';
  return valid ? { patch: saved.patch, stale: false } : { patch: null, stale: true };
}
