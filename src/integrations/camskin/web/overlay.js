// Overlay OBS : dessine le skin sur fond TRANSPARENT a partir des donnees de visage envoyees
// par le suivi (fenetre du compagnon). Cette page n'ouvre jamais la camera : une Source
// navigateur OBS n'a pas de fenetre pour demander la permission. On la superpose a la
// source camera d'OBS (dont la qualite native est donc conservee).
import { toCatalog } from './skins.js';
import { createLazyLoader } from './lazy-loader.js';

const params = new URLSearchParams(location.search);
const canvas3d = document.getElementById('stage3d');
if (params.get('mirror') === '1') canvas3d.classList.add('mirror');

// Rendu 3D charge a la demande : three.js n'est telecharge que si un skin 3D est utilise.
// Un echec (contexte WebGL, import) est retente apres un delai (cf. lazy-loader.js).
const renderer3d = createLazyLoader(
  () => import('./skin3d.js').then((module) => module.createSkin3DRenderer({ canvas: canvas3d })),
  { onError: (error) => console.error('Rendu 3D indisponible', error) }
);

// Sans nouvelles du suivi depuis ce delai, le skin disparait plutot que de rester fige.
const STALE_MS = 400;
const state = { skin: null, catalog: toCatalog(), face: null, faceAt: 0 };

function connect() {
  const ws = new WebSocket(`ws://${location.host}/ws?role=overlay`);
  ws.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'state') {
        state.catalog = toCatalog(message.skins);
        state.skin = state.catalog[message.skin] ? message.skin : null;
        if (!state.skin) state.face = null;
      } else if (message.type === 'face') {
        state.face = message.face;
        state.faceAt = performance.now();
      }
    } catch { /* trame invalide ignoree */ }
  };
  ws.onclose = () => setTimeout(connect, 1000);
}
connect();

// L'image suivante est planifiée AVANT de dessiner : une exception de rendu (trame
// inattendue, modèle tiers incomplet) ne coûte qu'une image au lieu d'arrêter l'overlay
// jusqu'au rechargement de la source OBS.
function frame() {
  requestAnimationFrame(frame);
  try {
    drawFrame();
  } catch (error) {
    console.warn('Image CamSkin non rendue', error);
  }
}

function drawFrame() {
  const face = state.face;
  const skin = state.skin && state.catalog[state.skin];
  const live = Boolean(skin && face && performance.now() - state.faceAt < STALE_MS);
  const drawn = live && renderer3d.get()?.render(face, state.skin, skin.model);
  if (!drawn) renderer3d.current?.clear();
}
requestAnimationFrame(frame);
