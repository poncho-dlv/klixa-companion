// Torse retrouve par difference avec le decor vide. Quand la personne est debout, il ne reste que
// son buste dans l'image : sans tete ni epaules, le modele du corps ne renvoie plus rien. Or le
// decor photographie dit ou elle est : tout ce qui en differe, c'est elle. On en tire le centre et
// la largeur du buste, de quoi garder le torse du skin en place.
// Fragile par nature : un eclairage qui change fait differer toute l'image ; au-dela d'une part
// d'image changee, la mesure est refusee. Module pur (aucune dependance au navigateur).

/** Largeur de la grille d'analyse (px) : la silhouette n'a pas besoin de plus. */
export const GRID_WIDTH = 160;

const DEFAULTS = {
  // Ecart de couleur (somme des trois canaux, 0..765) a partir duquel un point n'est plus du decor.
  threshold: 90,
  // Part de l'image changee au-dela de laquelle la mesure est refusee (eclairage modifie). Haute :
  // mesure sur une vraie webcam, une personne debout pres de la camera change a elle seule 65 a 80 %
  // de l'image (45 a 55 % assise).
  maxCoverage: 0.92,
  // Largeur minimale du buste et trou tolere dans une ligne (fractions de la largeur de l'image).
  minWidth: 0.12,
  maxGap: 0.02,
  // Bande analysee, depuis le haut de l'image (fraction de la hauteur) et part de ses lignes qui
  // doivent porter le buste.
  band: 0.35,
  minRows: 0.6,
  // Le buste doit toucher le haut de l'image : c'est le cas « tete et epaules sorties par le haut ».
  topRows: 3
};

// Bandes laterales (fraction de la largeur) ou l'on mesure la derive de la camera, dispersion maximale
// des rapports pour s'y fier, et bornes du gain applique.
const STRIP = 0.1;
const MAX_SPREAD = 0.3;
const GAIN_RANGE = [0.4, 2.5];
const NO_GAIN = [1, 1, 1];

/**
 * Derive de la camera entre le decor et l'image : gain par canal (rouge, vert, bleu). Une webcam en
 * reglage automatique corrige son exposition et sa balance des blancs des qu'une personne entre dans le
 * champ, et toute l'image differe alors du decor. Le gain est mesure sur une bande laterale (la personne
 * est rarement sur les deux bords a la fois) : mediane du rapport image / decor. Si aucune bande n'est
 * coherente (la personne les couvre), pas de correction.
 * @returns {number[]} gains a appliquer au decor avant de le comparer a l'image
 */
export function estimateDrift(frame, plate, width, height) {
  const strip = Math.max(1, Math.round(width * STRIP));
  const measure = (from) => {
    const ratios = [[], [], []];
    for (let y = 0; y < height; y++) {
      for (let x = from; x < from + strip; x++) {
        const p = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) ratios[c].push((frame[p + c] + 8) / (plate[p + c] + 8));
      }
    }
    let spread = 0;
    const gains = ratios.map((values) => {
      values.sort((a, b) => a - b);
      const at = (q) => values[Math.min(values.length - 1, Math.floor(values.length * q))];
      spread = Math.max(spread, at(0.75) - at(0.25));
      return Math.min(GAIN_RANGE[1], Math.max(GAIN_RANGE[0], at(0.5)));
    });
    return { gains, spread };
  };
  const left = measure(0);
  const right = measure(width - strip);
  const best = left.spread <= right.spread ? left : right;
  return best.spread <= MAX_SPREAD ? best.gains : NO_GAIN;
}

/**
 * Masque des points qui different du decor. `frame` et `plate` : pixels RGBA de meme taille ; `gains` :
 * derive de la camera (voir estimateDrift), appliquee au decor.
 * @returns {number} part de l'image qui differe (0..1)
 */
export function differenceMask(frame, plate, out, threshold = DEFAULTS.threshold, gains = NO_GAIN) {
  let changed = 0;
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const distance = Math.abs(frame[p] - plate[p] * gains[0]) + Math.abs(frame[p + 1] - plate[p + 1] * gains[1]) + Math.abs(frame[p + 2] - plate[p + 2] * gains[2]);
    out[i] = distance > threshold ? 1 : 0;
    changed += out[i];
  }
  return out.length ? changed / out.length : 0;
}

// Contours du decor : ecart de luminosite minimal entre deux points voisins (0..255), et rapport accepte
// entre ce contour et celui de l'image (l'exposition de la camera change).
const EDGE_MIN = 24;
const EDGE_RATIO = [0.4, 2.5];
const luma = (pixels, p) => 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];

/**
 * Part des contours du decor encore reconnaissables dans l'image (0..1) : proche de 0 quand une main bouche
 * l'objectif, meme si par hasard des points ont la couleur du decor. 1 pour un decor sans aucun contour
 * (rien a en conclure).
 */
export function decorSeen(frame, plate, width, height) {
  let edges = 0;
  let kept = 0;
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const p = (y * width + x) * 4;
      for (const next of [p + 4, p + width * 4]) {
        const reference = luma(plate, next) - luma(plate, p);
        if (Math.abs(reference) < EDGE_MIN) continue;
        edges++;
        const ratio = (luma(frame, next) - luma(frame, p)) / reference;
        if (ratio >= EDGE_RATIO[0] && ratio <= EDGE_RATIO[1]) kept++;
      }
    }
  }
  return edges ? kept / edges : 1;
}

// Plus longue suite de points « personne » d'une ligne, petits trous toleres : [debut, fin] ou null.
function longestRun(mask, width, row, maxGap) {
  let best = null;
  let start = -1;
  let last = -1;
  const offset = row * width;
  const close = () => {
    if (start >= 0 && (!best || last - start > best[1] - best[0])) best = [start, last];
    start = -1;
  };
  for (let x = 0; x < width; x++) {
    if (!mask[offset + x]) continue;
    if (start >= 0 && x - last - 1 > maxGap) close();
    if (start < 0) start = x;
    last = x;
  }
  close();
  return best;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * Buste vu dans le masque : centre et largeur (fractions de la largeur de l'image), mesures dans
 * une bande en haut de l'image. null si le buste ne touche pas le haut de l'image, s'il est trop
 * etroit ou trop morcele.
 * @param {Uint8Array} mask un octet par point (0 decor, 1 personne), lignes de haut en bas
 * @returns {{ center: number, width: number } | null}
 */
export function torsoFromMask(mask, width, height, options = {}) {
  const p = { ...DEFAULTS, ...options };
  const minRun = p.minWidth * width;
  const maxGap = Math.max(1, Math.round(p.maxGap * width));
  const usable = (row) => {
    const run = longestRun(mask, width, row, maxGap);
    return run && run[1] - run[0] + 1 >= minRun ? run : null;
  };
  for (let row = 0; row < Math.min(p.topRows, height); row++) {
    if (!usable(row)) return null;
  }
  const rows = Math.max(1, Math.round(p.band * height));
  const centers = [];
  const widths = [];
  for (let row = 0; row < rows; row++) {
    const run = usable(row);
    if (!run) continue;
    centers.push((run[0] + run[1] + 1) / 2);
    widths.push(run[1] - run[0] + 1);
  }
  if (centers.length < p.minRows * rows) return null;
  return { center: median(centers) / width, width: median(widths) / width };
}

// Les articulations d'epaule sont en retrait du bord du buste (bras le long du corps compris).
const SHOULDER_SHARE = 0.72;
// Hauteur des epaules, juste au-dessus du bord haut de l'image (fraction de la hauteur).
const SHOULDER_Y = -0.06;
const POINT_COUNT = 15;
const SHOULDER_L = 3;
const SHOULDER_R = 4;

/**
 * Points de corps (meme forme que le suivi, voir body-rig.js) pour un buste mesure : seules les
 * epaules sont renseignees, placees juste au-dessus de l'image ; le reste est marque invisible, le
 * squelette le deduit (bras au repos, hanches sous les epaules).
 */
export function bodyFromTorso(torso) {
  const half = (torso.width * SHOULDER_SHARE) / 2;
  const body = Array.from({ length: POINT_COUNT }, () => [torso.center, 2, 0, 0]);
  // Image non retournee : l'epaule gauche de la personne est a droite.
  body[SHOULDER_L] = [torso.center + half, SHOULDER_Y, 0, 1];
  body[SHOULDER_R] = [torso.center - half, SHOULDER_Y, 0, 1];
  return body;
}

/**
 * Mesure lissee d'une image a l'autre. `sample(source, width, height)` rend les pixels RGBA de
 * `source` reduits a cette taille (canvas 2D dans le navigateur).
 */
export function createPlateSilhouette({ sample, options = {} }) {
  let plate = null; // { pixels, width, height }
  let mask = new Uint8Array(0);
  let smooth = null;
  const maxCoverage = options.maxCoverage ?? DEFAULTS.maxCoverage;
  const last = { coverage: 0, found: false, at: 0, gains: NO_GAIN, decor: 1 };

  return {
    /** Decor vide de reference ; `null` l'oublie. */
    setPlate(source, aspect) {
      smooth = null;
      if (!source) {
        plate = null;
        return;
      }
      const height = Math.max(8, Math.round(GRID_WIDTH / aspect));
      plate = { pixels: sample(source, GRID_WIDTH, height).slice(), width: GRID_WIDTH, height };
      mask = new Uint8Array(GRID_WIDTH * height);
    },
    /** Buste dans `frame` (meme format d'image que le decor), ou null. */
    measure(frame) {
      last.found = false;
      if (!plate) return null;
      last.at = performance.now();
      const pixels = sample(frame, plate.width, plate.height);
      last.gains = estimateDrift(pixels, plate.pixels, plate.width, plate.height);
      last.coverage = differenceMask(pixels, plate.pixels, mask, options.threshold, last.gains);
      last.decor = decorSeen(pixels, plate.pixels, plate.width, plate.height);
      const torso = last.coverage <= maxCoverage ? torsoFromMask(mask, plate.width, plate.height, options) : null;
      if (!torso) {
        smooth = null;
        return null;
      }
      smooth = smooth
        ? { center: smooth.center + (torso.center - smooth.center) * 0.35, width: smooth.width + (torso.width - smooth.width) * 0.2 }
        : torso;
      last.found = true;
      return smooth;
    },
    /**
     * Derniere mesure : part de l'image changee, buste trouve ou non, part du decor reconnaissable, et
     * `filled` : quelque chose remplit l'image (buste debout ou objectif bouche).
     */
    info() {
      return { coverage: last.coverage, found: last.found, gains: last.gains, decor: last.decor, filled: last.found || last.coverage > maxCoverage };
    },
    /** Masque de la derniere mesure (affichage de diagnostic), ou null si elle date de plus de maxAgeMs. */
    mask(maxAgeMs = 250) {
      if (!plate || performance.now() - last.at > maxAgeMs) return null;
      return { data: mask, width: plate.width, height: plate.height };
    }
  };
}
