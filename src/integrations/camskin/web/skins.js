// Aucun skin n'est livré avec l'application : tous viennent du store (skin-store.js), et les pages en reçoivent la
// liste du serveur local (`catalog`). `body` : le suivi calcule aussi le corps et les mains.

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
