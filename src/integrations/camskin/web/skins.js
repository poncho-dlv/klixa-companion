// Skins livrés avec l'application. Chacun est un modele 3D decrit par un manifeste (voir skin-manifest.js) : tete et
// corps a part, rendus par skin3d.js. `body` : le suivi calcule aussi le corps et les mains. Ceux du store
// s'y ajoutent (skin-store.js) : les pages reçoivent la liste complète du serveur local (`catalog`).
export const SKINS = {
  frog: { label: 'Grenouille', model: '/models/skins/frog/manifest.json', body: true },
  dragon: { label: 'Dragon', model: '/models/skins/dragon/manifest.json', body: true }
};

/** Vrai si le skin a un corps : le suivi doit calculer la pose du corps en plus du visage. */
function hasBody(skin) {
  return skin?.body === true;
}

/**
 * Vrai si le suivi doit calculer le corps et les mains. Le skin posé par Klixa
 * (`serverSkin`) décide de ce qui part vers OBS : un autre skin choisi pour l'aperçu
 * (`override`) ne doit pas priver l'overlay du corps, d'où le « ou ».
 */
export function needsBodyTracking({ body, serverSkin, override, catalog }) {
  return Boolean(body) && (hasBody(catalog[serverSkin]) || hasBody(catalog[override]));
}

/**
 * Skins par identifiant, depuis la liste envoyée par le serveur local. Sans prototype : un identifiant ne
 * tombe jamais sur une propriété héritée.
 * @param {Array<{ id: string, label: string, model: string, body: boolean }>} [list]
 * @returns {Record<string, { id: string, label: string, model: string, body: boolean }>}
 */
export function toCatalog(list) {
  return Object.assign(Object.create(null), Object.fromEntries((list ?? []).map((skin) => [skin.id, skin])));
}
