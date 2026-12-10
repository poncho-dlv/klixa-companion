import { t, getLanguage, setLanguage, resolveLanguage } from '../../src/i18n/core.js';

const form = document.querySelector('#config');
const message = document.querySelector('#message');
const statusLine = document.querySelector('#status');
const statusIcon = document.querySelector('#statusIcon');
const statusMessage = document.querySelector('#statusMessage');
const autoLaunch = document.querySelector('#autoLaunch');
const languageSelect = document.querySelector('#languageSelect');
const pairBtn = document.querySelector('#pairBtn');
const pairCode = document.querySelector('#pairCode');
const pairCodeValue = document.querySelector('#pairCodeValue');
const pairCodeTimer = document.querySelector('#pairCodeTimer');
const pairMessage = document.querySelector('#pairMessage');
const disconnectBtn = document.querySelector('#disconnectBtn');
const updateBanner = document.querySelector('#updateBanner');
const updateBannerMessage = document.querySelector('#updateBannerMessage');
const updateInstallBtn = document.querySelector('#updateInstallBtn');
const hueBridgeIp = document.querySelector('#hueBridgeIp');
const hueBridgePort = document.querySelector('#hueBridgePort');
const huePairBtn = document.querySelector('#huePairBtn');
const hueMessage = document.querySelector('#hueMessage');
const hueStatus = document.querySelector('#hueStatus');
const hueUnpairBtn = document.querySelector('#hueUnpairBtn');
const hueStepButtons = [...document.querySelectorAll('#hueSteps button[data-hue-step]')];
const huePanels = [...document.querySelectorAll('[data-hue-panel]')];
const hueDiscoverBtn = document.querySelector('#hueDiscoverBtn');
const hueLampList = document.querySelector('#hueLampList');
const hueLampMessage = document.querySelector('#hueLampMessage');
const hueLightIds = document.querySelector('#hueLightIds');
const hueSummary = document.querySelector('#hueSummary');
const hueRecap = document.querySelector('#hueRecap');
const hueWizard = document.querySelector('#hueWizard');
const hueRecapBridge = document.querySelector('#hueRecapBridge');
const hueRecapPairing = document.querySelector('#hueRecapPairing');
const hueRecapIntegration = document.querySelector('#hueRecapIntegration');
const hueRecapLampList = document.querySelector('#hueRecapLamps');
const hueRecapMessage = document.querySelector('#hueRecapMessage');
const hueReconfigureBtn = document.querySelector('#hueReconfigureBtn');
const hueCancelBtn = document.querySelector('#hueCancelBtn');
const deviceNewId = document.querySelector('#deviceNewId');
const deviceNewName = document.querySelector('#deviceNewName');
const deviceGenerateBtn = document.querySelector('#deviceGenerateBtn');
const devicesMessage = document.querySelector('#devicesMessage');
const deviceNewToken = document.querySelector('#deviceNewToken');
const deviceNewTokenValue = document.querySelector('#deviceNewTokenValue');
const devicesTokenList = document.querySelector('#devicesTokenList');
const devicesConnectedList = document.querySelector('#devicesConnectedList');
const obsEnabled = document.querySelector('input[name="OBS_ENABLED"]');
const obsConnectionBtn = document.querySelector('#obsConnectionBtn');
const streamerbotEnabled = document.querySelector('input[name="SB_ENABLED"]');
const streamerbotConnectionBtn = document.querySelector('#streamerbotConnectionBtn');
const camskinPort = document.querySelector('#camskinPort');
const camskinUrl = document.querySelector('#camskinUrl');
const camskinCopyBtn = document.querySelector('#camskinCopyBtn');
const camskinPreviewBtn = document.querySelector('#camskinPreviewBtn');
const integrationStatusEls = new Map(
  [...document.querySelectorAll('.integration-status[data-integration]')].map((el) => [el.dataset.integration, el])
);

// Applique les traductions statiques (attributs data-i18n posés dans index.html) et la
// langue du document. Appelé au chargement puis à chaque changement de langue (cf.
// languageSelect ci-dessous) : les libellés purement statiques (labels, boutons
// "Enregistrer", nav...) sont couverts ici, le reste (statuts, messages dynamiques,
// panneaux générés en JS) est re-rendu séparément par applyLanguage().
function applyStaticTranslations() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  document.documentElement.lang = getLanguage();
}

// Champs non-secrets (URL/hôte/port) verrouillés tant que l'intégration correspondante
// répond — même intention que le verrouillage des secrets ci-dessous : éviter une
// modification accidentelle pendant que tout marche. Le toggle *_ENABLED reste toujours
// éditable (le désactiver est l'échappatoire pour reconfigurer une intégration bloquée).
const INTEGRATION_PLAIN_FIELDS = {
  obs: [document.querySelector('input[name="OBS_WS_HOST"]'), document.querySelector('input[name="OBS_WS_PORT"]')],
  streamerbot: [document.querySelector('input[name="SB_HOST"]'), document.querySelector('input[name="SB_PORT"]')]
};
const INTEGRATION_ENABLED_KEYS = {
  obs: 'OBS_ENABLED',
  streamerbot: 'SB_ENABLED',
  camskin: 'CAMSKIN_ENABLED'
};

// Champs secrets (mot de passe / token) : jamais reaffiches en clair. Une fois
// configures cote store, le champ se verrouille sur un masque factice — cliquer
// dessus (focus) le vide et le deverrouille pour saisir une nouvelle valeur. Tant
// qu'il reste verrouille, sa valeur n'est pas envoyee a la sauvegarde (cf. submit
// plus bas), donc pas de "laisser vide pour conserver" a interpreter.
const SECRET_MASK = '••••••••';
const secretFields = [
  { input: document.querySelector('#obsWsPassword'), configuredKey: 'OBS_WS_PASSWORD_CONFIGURED', statusId: 'obs' },
  { input: document.querySelector('#sbPassword'), configuredKey: 'SB_PASSWORD_CONFIGURED', statusId: 'streamerbot' }
  // COMPANION_LOCAL_TOKEN n'a plus de champ dans le DOM : généré et géré entièrement
  // par main.js (cf. Réseau local, un seul toggle) — rien à masquer/déverrouiller ici.
];

// Chemins FontAwesome (circle-check / triangle-exclamation) inlines en SVG : la CSP
// interdit de charger une police/feuille de style externe, donc pas de webfont FA.
const ICON_CHECK = 'M256 512a256 256 0 1 1 0-512 256 256 0 1 1 0 512zM374 145.7c-10.7-7.8-25.7-5.4-33.5 5.3L221.1 315.2 169 263.1c-9.4-9.4-24.6-9.4-33.9 0s-9.4 24.6 0 33.9l72 72c5 5 11.8 7.5 18.8 7s13.4-4.1 17.5-9.8L379.3 179.2c7.8-10.7 5.4-25.7-5.3-33.5z';
const ICON_WARNING = 'M256 0c14.7 0 28.2 8.1 35.2 21l216 400c6.7 12.4 6.4 27.4-.8 39.5S486.1 480 472 480L40 480c-14.1 0-27.2-7.4-34.4-19.5s-7.5-27.1-.8-39.5l216-400c7-12.9 20.5-21 35.2-21zm0 352a32 32 0 1 0 0 64 32 32 0 1 0 0-64zm0-192c-18.2 0-32.7 15.5-31.4 33.7l7.4 104c.9 12.5 11.4 22.3 23.9 22.3 12.6 0 23-9.7 23.9-22.3l7.4-104c1.3-18.2-13.1-33.7-31.4-33.7z';

// Navigation en pages dediees (une section = une page), a la place de l'ancien
// empilement vertical unique. Le formulaire #config reste UNIQUE et englobe toutes
// les pages (un bouton "Enregistrer" par page ne fait que declencher le meme submit
// via son attribut form) : masquer une page via [hidden] ne retire pas ses champs de
// FormData, donc chaque "Enregistrer" sauvegarde en realite l'integralite de la
// config, quelle que soit la page affichee. Le main (config:save) reconfigure donc
// chaque integration dont la config a change, pas seulement celle du bouton clique
// (cf. planRuntimeUpdate dans desktop/main-helpers.js).
const lockBanner = document.querySelector('#lockBanner');
const lockBannerMessage = document.querySelector('#lockBannerMessage');
const pageTitle = document.querySelector('#pageTitle');
const pageDescription = document.querySelector('#pageDescription');
const navButtons = new Map(
  [...document.querySelectorAll('.config-button[data-page]')].map((el) => [el.dataset.page, el])
);
const pageSections = new Map(
  [...document.querySelectorAll('.page[data-page]')].map((el) => [el.dataset.page, el])
);
let activePage = 'connexion';

function setActivePage(id) {
  if (!pageSections.has(id)) return;
  activePage = id;
  for (const [pid, section] of pageSections) section.hidden = pid !== id;
  for (const [pid, btn] of navButtons) btn.classList.toggle('active', pid === id);
  pageTitle.textContent = t(`pages.${id}.title`);
  pageDescription.textContent = t(`pages.${id}.description`);
}

// Le compagnon n'est utilisable que lie ET connecte a la console Klixa : c'est elle qui
// annonce les fonctionnalites du plan de l'espace (`cloudStatus.features`). Pages
// d'integration verrouillees selon l'etat :
//  - 'unlinked' : pas lie a une console -> menu grise, retour sur la page Connexion ;
//  - 'offline'  : lie mais liaison coupee (redemarrage, reseau) -> page grisee + bandeau,
//                 SANS redirection (sinon la page sauterait a chaque sauvegarde) ;
//  - 'premium'  : connecte mais fonctionnalite non incluse dans le plan de l'espace.
const LOCK_EXEMPT_PAGES = new Set(['connexion', 'settings']);
// Page -> cle de fonctionnalite du plan (`describePlanFeatures` cote cloud).
const FEATURE_PAGES = { devices: 'devices', camskin: 'camskin' };

for (const [pid, btn] of navButtons) {
  btn.addEventListener('click', () => { setActivePage(pid); applyPageLocks(); });
}

setActivePage('connexion');

let lastStatus = { running: false, message: t('status.starting') };
let lastCloudStatus = { connected: false, features: {} };
let lastConfig = {};
let lastIntegrationStatus = null;
const pendingConnections = new Set();

// Le sous-titre reflete en priorite la liaison cloud (c'est ce qui interesse le
// streamer au quotidien) et retombe sur le statut du runtime local sinon.
function renderHeaderStatus() {
  const connected = Boolean(lastCloudStatus.connected);
  const ok = connected && lastStatus.running;
  statusMessage.textContent = connected
    ? t('status.connected')
    : lastCloudStatus.companionOutdated ? t('status.companionOutdated')
      : lastCloudStatus.serverOutdated ? t('status.serverOutdated')
        : lastCloudStatus.authError ? t('status.tokenRejected') : lastStatus.message;
  statusLine.className = `status-line ${ok ? 'ok' : 'error'}`;
  statusIcon.querySelector('path').setAttribute('d', ok ? ICON_CHECK : ICON_WARNING);
}

function renderStatus(status) {
  lastStatus = status;
  renderHeaderStatus();
}

// Le verrouillage du menu se base sur la config PERSISTEE (CLOUD_WS_URL present ou
// non), pas sur le statut WS live : sauver la config ou appairer Hue redemarre tout
// le runtime (donc coupe puis rouvre la liaison cloud un instant), et piloter le menu
// sur ce flottement aurait fait sauter la page active a chaque sauvegarde. Le statut
// live (cloud:status) reste reserve au texte du header et aux eventuelles features
// tenant gatees cote cloud.
function renderPairingUi() {
  const linked = Boolean(lastConfig.CLOUD_WS_URL);
  disconnectBtn.hidden = !linked;
  // Rien à faire sur cette page une fois lié (le "Déconnecter" de la sidebar suffit) :
  // masquée plutôt que juste désactivée.
  navButtons.get('connexion').hidden = linked;
  applyPageLocks();
}

function getPageLock(pid) {
  if (LOCK_EXEMPT_PAGES.has(pid)) return null;
  if (!lastConfig.CLOUD_WS_URL) return 'unlinked';
  if (!lastCloudStatus.connected) return 'offline';
  const featureKey = FEATURE_PAGES[pid];
  if (featureKey && lastCloudStatus.features?.[featureKey] !== true) return 'premium';
  return null;
}

function applyPageLocks() {
  const unlinked = !lastConfig.CLOUD_WS_URL;
  for (const [pid, btn] of navButtons) {
    const lock = getPageLock(pid);
    btn.disabled = lock === 'unlinked';
    if (lock === 'premium') btn.dataset.badge = t('nav.premiumBadge');
    else delete btn.dataset.badge;
    const section = pageSections.get(pid);
    if (section) {
      section.inert = lock === 'offline' || lock === 'premium';
      section.classList.toggle('page-locked', section.inert);
    }
  }
  if (unlinked) { if (activePage !== 'settings') setActivePage('connexion'); }
  else if (activePage === 'connexion') setActivePage('obs');

  const activeLock = getPageLock(activePage);
  const messageKey = activeLock === 'offline' ? 'lock.offline' : activeLock === 'premium' ? 'lock.premium' : '';
  lockBanner.hidden = !messageKey;
  lockBannerMessage.textContent = messageKey ? t(messageKey) : '';
}

function isHueEnabled() {
  return lastConfig.HUE_ENABLED !== false && lastConfig.HUE_ENABLED !== 'false';
}

function renderHueUi() {
  const enabled = isHueEnabled();
  const paired = Boolean(lastConfig.HUE_APP_KEY_CONFIGURED);
  const connected = Boolean(lastIntegrationStatus?.hue?.ok);
  huePairBtn.hidden = paired;
  hueUnpairBtn.hidden = !paired;
  hueBridgeIp.readOnly = connected;
  hueBridgePort.readOnly = connected;

  const icon = hueStatus.querySelector('path');
  const span = hueStatus.querySelector('span');
  if (!enabled) {
    hueStatus.className = 'integration-status status-line';
    icon.setAttribute('d', '');
    span.textContent = t('common.disabled');
  } else {
    hueStatus.className = `integration-status status-line ${connected ? 'ok' : 'error'}`;
    icon.setAttribute('d', connected ? ICON_CHECK : ICON_WARNING);
    span.textContent = connected ? t('common.connected') : t('common.notConnected');
  }
  renderHueWizard();
}

// ── Page Hue : deux vues.
//  - « recap » : compte rendu de l'état ENREGISTRÉ (bridge, appairage, intégration, lampes) ;
//    c'est la vue d'arrivée dès que le bridge est appairé ET qu'une sélection est enregistrée,
//    et celle où l'on retombe après « Enregistrer ». « Reconfigurer » relance l'assistant.
//  - « wizard » : 1 Bridge (IP + appairage) → 2 Lampes (recherche + choix) → 3 Activation.
// La sélection des lampes vit ICI (champ caché HUE_LIGHT_IDS, enregistré avec le reste de la
// page) : Klixa ne reçoit que les lampes choisies, avec leur type (commande hue.lights).
let hueView = 'wizard';
let hueViewChosen = false; // la vue initiale se déduit de la config enregistrée, une seule fois
let hueStep = 1;
let configLoaded = false; // tant que la config n'est pas chargée, « non appairé » n'est pas fiable
let hueBridgeLamps = [];
let hueDiscovering = false;
let hueDiscoverAttempted = false;
// Lampes du bridge lues pour le récapitulatif (noms/types des ids enregistrés) : null = pas
// encore lues ; relues à chaque entrée dans la vue, jamais à chaque rendu (le statut des
// intégrations relance ce rendu en boucle).
let hueRecapLamps = null;
let hueRecapLoading = false;

function isHuePaired() {
  return Boolean(lastConfig.HUE_APP_KEY_CONFIGURED);
}

// Sélection ENREGISTRÉE (≠ champ caché, qui est la copie de travail de l'assistant) :
// chaîne vide = jamais choisie ; `[]` = choix explicite « aucune lampe ».
function hasSavedHueSelection() {
  return String(lastConfig.HUE_LIGHT_IDS ?? '').trim() !== '';
}

// Electron préfixe les erreurs d'IPC (« Error invoking remote method 'x': Error: … ») : on
// n'affiche que le message utile.
function ipcErrorMessage(error) {
  return String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
}

function parseHueIds(raw) {
  try {
    const ids = JSON.parse(raw || '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function readHueSelection() {
  return parseHueIds(hueLightIds.value);
}

function writeHueSelection(ids) {
  hueLightIds.value = JSON.stringify([...new Set(ids)]);
  renderHueSummary();
}

function renderHueSummary() {
  if (!hueLightIds.value.trim()) hueSummary.textContent = t('hue.summaryNotChosen');
  else hueSummary.textContent = t('hue.summarySelected', { count: readHueSelection().length });
}

function renderHueLampList() {
  hueLampList.innerHTML = '';
  if (hueBridgeLamps.length === 0) {
    const li = document.createElement('li');
    li.className = 'lamp-empty';
    li.textContent = hueDiscovering ? t('hue.discovering') : t('hue.noLampListed');
    hueLampList.appendChild(li);
    return;
  }

  const selected = new Set(readHueSelection());
  for (const lamp of hueBridgeLamps) {
    const li = document.createElement('li');
    li.className = 'lamp-row lamp-row--check';
    const line = document.createElement('label');
    line.className = 'lamp-line';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(lamp.id);
    checkbox.addEventListener('change', () => {
      const current = new Set(readHueSelection());
      if (checkbox.checked) current.add(lamp.id);
      else current.delete(lamp.id);
      writeHueSelection([...current]);
    });
    const name = document.createElement('span');
    name.className = 'lamp-label';
    name.textContent = lamp.name;
    const kind = document.createElement('span');
    kind.className = 'lamp-meta';
    kind.textContent = t(`hue.kind.${lamp.kind}`);
    line.append(checkbox, name, kind);
    li.appendChild(line);
    hueLampList.appendChild(li);
  }
}

async function discoverHueLamps() {
  hueDiscoverAttempted = true;
  hueDiscovering = true;
  hueDiscoverBtn.disabled = true;
  hueLampMessage.className = '';
  hueLampMessage.textContent = t('hue.discovering');
  renderHueLampList();
  try {
    const result = await window.klixa.hueDiscover();
    hueBridgeLamps = Array.isArray(result?.lights) ? result.lights : [];
    // Ids sélectionnés que le bridge ne connaît plus (lampe supprimée/réappairée) : retirés de
    // la copie de travail, pour que « Enregistrer » nettoie la sélection. Jamais sur une liste
    // vide (bridge qui ne répond pas correctement) ni sur « jamais choisi » (champ vide).
    if (hueBridgeLamps.length > 0 && hueLightIds.value.trim()) {
      const known = new Set(hueBridgeLamps.map((lamp) => lamp.id));
      writeHueSelection(readHueSelection().filter((id) => known.has(id)));
    }
    hueLampMessage.className = 'ok';
    hueLampMessage.textContent = t('hue.lampsFound', { count: hueBridgeLamps.length });
  } catch (error) {
    hueLampMessage.className = 'error';
    hueLampMessage.textContent = ipcErrorMessage(error);
  } finally {
    hueDiscovering = false;
    hueDiscoverBtn.disabled = false;
    renderHueLampList();
  }
}

function setHueStep(step) {
  const paired = isHuePaired();
  hueStep = paired ? Math.max(1, Math.min(3, step)) : 1;
  renderHueWizard();
}

async function loadHueRecapLamps() {
  hueRecapLoading = true;
  try {
    const result = await window.klixa.hueDiscover();
    hueRecapLamps = { lights: Array.isArray(result?.lights) ? result.lights : [], error: '' };
  } catch (error) {
    hueRecapLamps = { lights: [], error: ipcErrorMessage(error) };
  } finally {
    hueRecapLoading = false;
    renderHueWizard();
  }
}

function setRecapValue(element, text, state) {
  element.textContent = text;
  element.className = `lamp-meta${state ? ` ${state}` : ''}`;
}

function appendRecapLampRow(text, meta) {
  const li = document.createElement('li');
  li.className = 'lamp-row';
  const line = document.createElement('div');
  line.className = 'lamp-line';
  const name = document.createElement('span');
  name.className = 'lamp-label';
  name.textContent = text;
  line.appendChild(name);
  if (meta) {
    const kind = document.createElement('span');
    kind.className = 'lamp-meta';
    kind.textContent = meta;
    line.appendChild(kind);
  }
  li.appendChild(line);
  hueRecapLampList.appendChild(li);
}

function appendRecapLampNote(text) {
  const li = document.createElement('li');
  li.className = 'lamp-empty';
  li.textContent = text;
  hueRecapLampList.appendChild(li);
}

// Compte rendu de la config ENREGISTRÉE (lastConfig), jamais de la copie de travail de
// l'assistant : ce qu'on voit ici est ce que le compagnon applique réellement.
function renderHueRecap() {
  const enabled = isHueEnabled();
  const connected = Boolean(lastIntegrationStatus?.hue?.ok);
  const paired = isHuePaired();
  setRecapValue(hueRecapBridge, `${lastConfig.HUE_BRIDGE_IP || '—'}:${lastConfig.HUE_BRIDGE_PORT || '443'}`);
  setRecapValue(hueRecapPairing, paired ? t('hue.recapPaired') : t('hue.recapNotPaired'), paired ? 'ok' : 'error');
  if (!enabled) setRecapValue(hueRecapIntegration, t('common.disabled'));
  else setRecapValue(hueRecapIntegration, connected ? t('common.connected') : t('common.notConnected'), connected ? 'ok' : 'error');

  hueRecapLampList.innerHTML = '';
  hueRecapMessage.className = 'field-hint';
  hueRecapMessage.textContent = '';
  if (!hasSavedHueSelection()) {
    appendRecapLampNote(t('hue.recapNotChosen'));
    return;
  }
  const savedIds = [...new Set(parseHueIds(lastConfig.HUE_LIGHT_IDS))];
  if (savedIds.length === 0) {
    appendRecapLampNote(t('hue.recapNoLamps'));
    return;
  }

  if (hueRecapLamps === null) {
    appendRecapLampNote(t('hue.discovering'));
    if (!hueRecapLoading) loadHueRecapLamps();
    return;
  }
  // Bridge injoignable : on n'a pas les noms, mais on sait au moins combien de lampes sont enregistrées.
  if (hueRecapLamps.error) {
    appendRecapLampNote(t('hue.summarySelected', { count: savedIds.length }));
    hueRecapMessage.className = 'field-hint error';
    hueRecapMessage.textContent = t('hue.recapLampsError', { message: hueRecapLamps.error });
    return;
  }
  const selected = new Set(savedIds);
  const found = hueRecapLamps.lights.filter((lamp) => selected.has(lamp.id));
  for (const lamp of found) appendRecapLampRow(lamp.name, t(`hue.kind.${lamp.kind}`));
  // Ids enregistrés qui n'existent plus sur le bridge (lampe supprimée/réappairée) : ignorés
  // par Klixa, on le signale plutôt que de les faire disparaître en silence.
  if (found.length < savedIds.length) {
    hueRecapMessage.className = 'field-hint error';
    hueRecapMessage.textContent = t('hue.recapMissing', { count: savedIds.length - found.length });
  }
}

function showHueRecap() {
  hueView = 'recap';
  hueRecapLamps = null;
  renderHueWizard();
}

// « Reconfigurer » : on rejoue l'assistant depuis le début. La copie de travail (champ caché,
// case « activé ») part de la config enregistrée, donc la sélection actuelle est pré-cochée.
function startHueWizard() {
  hueView = 'wizard';
  hueStep = 1;
  hueBridgeLamps = [];
  hueDiscoverAttempted = false;
  renderHueWizard();
}

// « Annuler » : on abandonne les modifications non enregistrées de l'assistant (uniquement
// les champs Hue — les autres pages du formulaire ne sont pas touchées) et on revient au compte rendu.
function cancelHueWizard() {
  hueBridgeIp.value = lastConfig.HUE_BRIDGE_IP ?? '';
  hueBridgePort.value = lastConfig.HUE_BRIDGE_PORT ?? '';
  hueLightIds.value = lastConfig.HUE_LIGHT_IDS ?? '';
  form.elements.HUE_ENABLED.checked = isHueEnabled();
  hueMessage.textContent = '';
  hueLampMessage.textContent = '';
  showHueRecap();
}

function renderHueWizard() {
  const paired = isHuePaired();
  // La vue initiale n'est figée qu'une fois la vraie config connue : sinon un premier rendu
  // (avant setForm) figerait l'assistant à l'étape 1 et le récapitulatif ne s'ouvrirait jamais.
  if (configLoaded && !hueViewChosen) {
    hueViewChosen = true;
    hueView = paired && hasSavedHueSelection() ? 'recap' : 'wizard';
    hueStep = paired ? 2 : 1;
  }

  // Bridge délié : plus de récapitulatif ni de liste de lampes, tout repart de l'étape 1.
  if (!paired) {
    hueView = 'wizard';
    hueStep = 1;
    hueBridgeLamps = [];
    hueDiscoverAttempted = false;
    hueRecapLamps = null;
  }

  const showRecap = hueView === 'recap';
  hueRecap.hidden = !showRecap;
  hueWizard.hidden = showRecap;
  if (showRecap) {
    renderHueRecap();
    return;
  }

  // Annulation possible seulement s'il y a un état enregistré à retrouver.
  hueCancelBtn.hidden = !(paired && hasSavedHueSelection());
  // Première arrivée sur l'étape « Lampes » : la recherche part toute seule (une seule fois
  // par appairage — ce rendu est aussi relancé par le statut des intégrations).
  if (paired && hueStep === 2 && !hueDiscoverAttempted && !hueDiscovering) discoverHueLamps();

  for (const button of hueStepButtons) {
    const step = Number(button.dataset.hueStep);
    button.classList.toggle('active', step === hueStep);
    button.classList.toggle('done', step < hueStep);
    button.disabled = step > 1 && !paired;
  }
  for (const panel of huePanels) panel.hidden = Number(panel.dataset.huePanel) !== hueStep;
  renderHueLampList();
  renderHueSummary();
}

for (const button of hueStepButtons) {
  button.addEventListener('click', () => setHueStep(Number(button.dataset.hueStep)));
}
document.querySelector('#hueNext1').addEventListener('click', () => {
  if (!isHuePaired()) {
    hueMessage.className = 'error';
    hueMessage.textContent = t('hue.pairFirst');
    return;
  }
  setHueStep(2);
});
document.querySelector('#hueNext2').addEventListener('click', () => setHueStep(3));
document.querySelector('#huePrev2').addEventListener('click', () => setHueStep(1));
document.querySelector('#huePrev3').addEventListener('click', () => setHueStep(2));
hueDiscoverBtn.addEventListener('click', discoverHueLamps);
hueReconfigureBtn.addEventListener('click', startHueWizard);
hueCancelBtn.addEventListener('click', cancelHueWizard);

// Ligne compacte du pattern « strip list » (miroir de .el-line côté Klixa) :
// libellé en ellipse + méta discrète + actions à droite, sur UNE seule ligne.
function lampRow({ title, meta, buttonLabel, onClick, extraNode }) {
  const li = document.createElement('li');
  li.className = 'lamp-row';
  const line = document.createElement('div');
  line.className = 'lamp-line';
  const titleEl = document.createElement('span');
  titleEl.className = 'lamp-label';
  titleEl.textContent = title;
  line.appendChild(titleEl);
  if (extraNode) line.appendChild(extraNode);
  if (meta) {
    const metaEl = document.createElement('span');
    metaEl.className = 'lamp-meta';
    metaEl.textContent = meta;
    line.appendChild(metaEl);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = buttonLabel;
  button.addEventListener('click', onClick);
  const actions = document.createElement('div');
  actions.className = 'lamp-actions';
  actions.appendChild(button);
  line.appendChild(actions);
  li.appendChild(line);
  return li;
}


// Appareils LAN génériques (RPi, ESP...) : contrairement à Hue, il n'y a pas de
// notion de "connecté/déconnecté" binaire à afficher dans le header — juste deux listes
// (tokens émis, devices actuellement connectés au hub). Pas de statut ok/erreur donc, et
// pas de garde tenant feature ici non plus : cette page gère des tokens LOCAUX,
// indépendants de ce que Klixa cloud autorise pour ce tenant (cf.
// docs/local-device-agent-plan.md côté Klixa — la feature tenant `devices` qui gate la
// carte admin Klixa cloud est distincte de cette page compagnon, toujours visible ici).
let lastDeviceTokens = [];
let lastConnectedDevices = [];

function renderDeviceTokens() {
  devicesTokenList.innerHTML = '';
  if (lastDeviceTokens.length === 0) {
    const li = document.createElement('li');
    li.className = 'lamp-empty';
    li.textContent = t('devices.noTokenYet');
    devicesTokenList.appendChild(li);
    return;
  }
  for (const entry of lastDeviceTokens) {
    const row = lampRow({
      title: entry.name || entry.deviceId,
      meta: t('devices.tokenMeta', { deviceId: entry.deviceId }),
      buttonLabel: t('devices.revokeAction'),
      onClick: async (event) => {
        if (!window.confirm(t('devices.revokeConfirm', { deviceId: entry.deviceId }))) return;
        const button = event.currentTarget;
        button.disabled = true;
        button.textContent = t('devices.revoking');
        try {
          await window.klixa.devicesRevokeToken(entry.deviceId);
          devicesMessage.className = 'ok';
          devicesMessage.textContent = t('devices.revoked', { deviceId: entry.deviceId });
          await refreshDeviceTokens();
          await refreshConnectedDevices();
        } catch (error) {
          devicesMessage.className = 'error';
          devicesMessage.textContent = error.message;
          button.disabled = false;
          button.textContent = t('devices.revokeAction');
        }
      }
    });
    devicesTokenList.appendChild(row);
  }
}

function renderConnectedDevices() {
  devicesConnectedList.innerHTML = '';
  if (lastConnectedDevices.length === 0) {
    const li = document.createElement('li');
    li.className = 'lamp-empty';
    li.textContent = t('devices.noneConnected');
    devicesConnectedList.appendChild(li);
    return;
  }
  // Pas de lampRow() ici : cette liste n'a aucune action par ligne (contrairement aux
  // tokens ci-dessus), lampRow impose un bouton qu'il faudrait sinon masquer après coup.
  for (const device of lastConnectedDevices) {
    const li = document.createElement('li');
    li.className = 'lamp-row';
    const line = document.createElement('div');
    line.className = 'lamp-line';
    const titleEl = document.createElement('span');
    titleEl.className = 'lamp-label';
    titleEl.textContent = device.name || device.deviceId;
    const metaEl = document.createElement('span');
    metaEl.className = 'lamp-meta';
    const elementLabels = (device.elements || []).map((el) => el.name || el.id).join(', ');
    metaEl.textContent = elementLabels || t('devices.noElements');
    line.append(titleEl, metaEl);
    li.appendChild(line);
    devicesConnectedList.appendChild(li);
  }
}

async function refreshDeviceTokens() {
  try {
    const { tokens } = await window.klixa.devicesListTokens();
    lastDeviceTokens = tokens || [];
  } catch (error) {
    devicesMessage.className = 'error';
    devicesMessage.textContent = error.message;
  }
  renderDeviceTokens();
}

async function refreshConnectedDevices() {
  try {
    const { devices } = await window.klixa.devicesList();
    lastConnectedDevices = devices || [];
  } catch {
    // Silencieux : ne pas écraser un message de génération/révocation récent pour un
    // simple rafraîchissement de la liste des connexions live.
  }
  renderConnectedDevices();
}

deviceGenerateBtn.addEventListener('click', async () => {
  const deviceId = deviceNewId.value.trim();
  const name = deviceNewName.value.trim();
  if (!deviceId) {
    devicesMessage.className = 'error';
    devicesMessage.textContent = t('devices.missingId');
    return;
  }
  deviceGenerateBtn.disabled = true;
  devicesMessage.className = '';
  devicesMessage.textContent = t('devices.generating');
  deviceNewToken.hidden = true;
  try {
    const result = await window.klixa.devicesGenerateToken(deviceId, name);
    deviceNewTokenValue.textContent = result.token;
    deviceNewToken.hidden = false;
    deviceNewId.value = '';
    deviceNewName.value = '';
    devicesMessage.className = 'ok';
    devicesMessage.textContent = t('devices.generated');
    await refreshDeviceTokens();
  } catch (error) {
    devicesMessage.className = 'error';
    devicesMessage.textContent = error.message;
  } finally {
    deviceGenerateBtn.disabled = false;
  }
});

// Rafraîchit la liste des devices connectés à chaque visite de la page ET en continu
// tant qu'elle reste affichée (un script peut se connecter/déconnecter à tout moment,
// sans action de l'utilisateur — contrairement au clic seul, ça couvre le cas où le
// streamer reste sur cette page en attendant que son appareil se connecte).
navButtons.get('devices')?.addEventListener('click', refreshConnectedDevices);
const devicesConnectedPoll = setInterval(() => {
  if (activePage === 'devices') refreshConnectedDevices();
}, 5000);
devicesConnectedPoll.unref?.();

refreshDeviceTokens();
refreshConnectedDevices();

// Statut connecte/deconnecte en direct par integration (OBS, Streamer.bot, fumee),
// pousse par polling depuis le process main (cf. onIntegrationStatus). Absence de
// cle = integration desactivee dans la config ; lastIntegrationStatus null = pas
// encore recu le premier statut depuis le dernier (re)demarrage du runtime.
function renderIntegrationStatus() {
  for (const [id, el] of integrationStatusEls) {
    const entry = lastIntegrationStatus?.[id];
    const span = el.querySelector('span');
    const icon = el.querySelector('path');
    if (!entry) {
      el.className = 'integration-status status-line';
      icon.setAttribute('d', '');
      const enabledKey = INTEGRATION_ENABLED_KEYS[id];
      const explicitlyDisabled = lastConfig[enabledKey] === false || lastConfig[enabledKey] === 'false';
      span.textContent = lastIntegrationStatus === null
        ? t('common.checking')
        : t(explicitlyDisabled ? 'common.disabled' : 'common.notConnected');
    } else {
      el.className = `integration-status status-line ${entry.ok ? 'ok' : 'error'}`;
      icon.setAttribute('d', entry.ok ? ICON_CHECK : ICON_WARNING);
      span.textContent = entry.ok ? t('common.connected') : (entry.error || t('common.notConnected'));
    }
  }

  // Pas de pairing pour OBS/Streamer.bot/la fumee (juste des champs que le streamer
  // tape lui-meme) : tant qu'une integration repond, TOUS ses champs (URL/hote/port +
  // secret) se verrouillent, pour eviter une modification accidentelle pendant que tout
  // marche ; desactiver l'integration (ou une vraie coupure de service) les rend de
  // nouveau editables.
  for (const [id, fields] of Object.entries(INTEGRATION_PLAIN_FIELDS)) {
    const connected = Boolean(lastIntegrationStatus?.[id]?.ok);
    for (const field of fields) field.readOnly = connected;
  }
  for (const field of secretFields) {
    if (!field.statusId) continue;
    // Le statut live est l'unique autorite : connecte = lecture seule,
    // deconnecte = editable, meme si le masque factice est encore affiche.
    const connected = Boolean(lastIntegrationStatus?.[field.statusId]?.ok);
    field.input.readOnly = connected;
  }

  renderConnectionButton('obs', obsConnectionBtn);
  renderConnectionButton('streamerbot', streamerbotConnectionBtn);
}

function renderConnectionButton(id, button) {
  const connected = Boolean(lastIntegrationStatus?.[id]?.ok);
  const pending = pendingConnections.has(id);
  button.textContent = pending
    ? t(connected ? 'common.disconnecting' : 'common.connecting')
    : t(connected ? 'common.disconnect' : 'common.connect');
  button.disabled = pending;
  button.classList.toggle('disconnect-btn', connected);
}

function lockSecretField(field) {
  field.input.value = SECRET_MASK;
  field.input.classList.add('masked-secret');
  field.input.dataset.masked = 'true';
}

function unlockSecretField(field) {
  field.input.value = '';
  field.input.readOnly = false;
  field.input.classList.remove('masked-secret');
  field.input.dataset.masked = 'false';
}

function renderSecretFields(config) {
  for (const field of secretFields) {
    if (config[field.configuredKey]) lockSecretField(field);
    else unlockSecretField(field);
  }
  // Le masque indique seulement qu'un secret existe. Le statut de connexion est
  // l'unique source de verite pour savoir si le champ est editable.
  renderIntegrationStatus();
}

for (const field of secretFields) {
  field.input.addEventListener('focus', () => {
    const connected = Boolean(lastIntegrationStatus?.[field.statusId]?.ok);
    if (connected) return;
    if (field.input.dataset.masked === 'true') unlockSecretField(field);
  });
}

function renderIntegrationStatusUpdate(status) {
  lastIntegrationStatus = status || {};
  for (const [id, enabledInput] of [
    ['obs', obsEnabled],
    ['streamerbot', streamerbotEnabled]
  ]) {
    if (pendingConnections.has(id)) {
      const disconnecting = !enabledInput.checked;
      if ((disconnecting && !lastIntegrationStatus[id]) || (!disconnecting && lastIntegrationStatus[id]?.ok)) {
        pendingConnections.delete(id);
      }
    }
  }
  renderIntegrationStatus();
  renderHueUi();
}

// Seuls `downloading`/`ready` meritent une banniere visible : `checking`/`idle` sont
// silencieux (verifications frequentes, rien a signaler la plupart du temps) et
// `error` reste dans les logs plutot que d'inquieter pour un echec transitoire
// (prochain check dans UPDATE_CHECK_INTERVAL_MS, cf. main.js).
let lastUpdateState = null;
function renderUpdateStatus(update) {
  lastUpdateState = update;
  const phase = update?.phase;
  if (phase === 'downloading') {
    updateBanner.hidden = false;
    updateInstallBtn.hidden = true;
    updateBannerMessage.textContent = t('update.downloading', { version: update.version });
  } else if (phase === 'ready') {
    updateBanner.hidden = false;
    updateInstallBtn.hidden = false;
    updateBannerMessage.textContent = t('update.ready', { version: update.version });
  } else {
    updateBanner.hidden = true;
    updateInstallBtn.hidden = true;
  }
}

updateInstallBtn.addEventListener('click', () => window.klixa.installUpdate());
window.klixa.getUpdateStatus().then(renderUpdateStatus);
window.klixa.onUpdateStatus(renderUpdateStatus);

function renderCloudStatus(cloudStatus) {
  lastCloudStatus = cloudStatus || { connected: false, features: {} };
  renderHeaderStatus();
  applyPageLocks();
}

// URL a coller dans la Source navigateur OBS : suit le port saisi (defaut 4777).
function renderCamskinUrl() {
  const port = Number.parseInt(camskinPort.value, 10);
  camskinUrl.value = `http://127.0.0.1:${Number.isInteger(port) && port > 0 ? port : 4777}/`;
}
camskinPort.addEventListener('input', renderCamskinUrl);
camskinCopyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(camskinUrl.value);
  camskinCopyBtn.textContent = t('camskin.copied');
  setTimeout(() => { camskinCopyBtn.textContent = t('camskin.copyUrl'); }, 1500);
});
camskinPreviewBtn.addEventListener('click', () => window.klixa.camskinPreview());

function setForm(config) {
  lastConfig = config;
  configLoaded = true;
  for (const field of form.elements) {
    if (!field.name) continue;
    if (field.type === 'checkbox') field.checked = config[field.name] !== false && config[field.name] !== 'false';
    else if (config[field.name] !== undefined) field.value = config[field.name];
  }
  autoLaunch.checked = Boolean(config.AUTO_LAUNCH);
  renderCamskinUrl();
  languageSelect.value = config.LANGUAGE || 'system';
  renderPairingUi();
  renderHueUi();
  renderSecretFields(config);
}

// Ré-applique la langue courante à TOUT ce qui est déjà rendu (déclenché au chargement
// et à chaque changement via languageSelect, cf. plus bas) : les libellés statiques
// (data-i18n) d'une part, et tout ce qui est généré/rendu dynamiquement en JS d'autre
// part (statuts, pages, panneaux...). `lang` est déjà résolu (fr/en, jamais
// 'system') par l'appelant via resolveLanguage().
function applyLanguage(lang) {
  setLanguage(lang);
  applyStaticTranslations();
  setActivePage(activePage);
  renderHeaderStatus();
  renderIntegrationStatus();
  renderHueUi();
  renderDeviceTokens();
  renderConnectedDevices();
  if (lastUpdateState) renderUpdateStatus(lastUpdateState);
  if (!pairingActive) pairBtn.textContent = t('connexion.pairButton');
}

languageSelect.addEventListener('change', async () => {
  const config = await window.klixa.setLanguage(languageSelect.value);
  lastConfig = { ...lastConfig, LANGUAGE: config.LANGUAGE };
  applyLanguage(resolveLanguage(config.LANGUAGE));
});

Promise.all([
  window.klixa.getConfig(),
  window.klixa.getStatus(),
  window.klixa.getCloudStatus(),
  window.klixa.getIntegrationStatus()
]).then(([config, status, cloudStatus, integrationStatus]) => {
  applyLanguage(resolveLanguage(config.LANGUAGE));
  setForm(config);
  renderStatus(status);
  renderCloudStatus(cloudStatus);
  renderIntegrationStatusUpdate(integrationStatus);
});
window.klixa.onStatus(renderStatus);
window.klixa.onCloudStatus(renderCloudStatus);
window.klixa.onIntegrationStatus(renderIntegrationStatusUpdate);

function bindConnectionButton(id, enabledInput, button) {
  button.addEventListener('click', () => {
    const connected = Boolean(lastIntegrationStatus?.[id]?.ok);
    enabledInput.checked = !connected;
    if (!form.reportValidity()) {
      enabledInput.checked = connected;
      return;
    }
    pendingConnections.add(id);
    renderIntegrationStatus();
    form.requestSubmit();
    setTimeout(() => {
      if (!pendingConnections.delete(id)) return;
      renderIntegrationStatus();
    }, 12000);
  });
}

bindConnectionButton('obs', obsEnabled, obsConnectionBtn);
bindConnectionButton('streamerbot', streamerbotEnabled, streamerbotConnectionBtn);

autoLaunch.addEventListener('change', async () => {
  autoLaunch.checked = await window.klixa.setAutoLaunch(autoLaunch.checked);
});

let pairingActive = false;
let pairCountdownTimer = null;

function stopPairCountdown() {
  if (pairCountdownTimer) clearInterval(pairCountdownTimer);
  pairCountdownTimer = null;
}

function startPairCountdown(expiresAt) {
  stopPairCountdown();
  const tick = () => {
    const remaining = Math.max(0, expiresAt - Date.now());
    const minutes = Math.floor(remaining / 60000);
    const seconds = String(Math.floor((remaining % 60000) / 1000)).padStart(2, '0');
    pairCodeTimer.textContent = remaining > 0 ? t('connexion.expiresIn', { minutes, seconds }) : t('connexion.codeExpired');
    if (remaining <= 0) stopPairCountdown();
  };
  tick();
  pairCountdownTimer = setInterval(tick, 1000);
}

function resetPairingUi() {
  pairingActive = false;
  pairCode.hidden = true;
  pairCodeValue.textContent = '';
  pairCodeTimer.textContent = '';
  stopPairCountdown();
  pairBtn.disabled = false;
  pairBtn.textContent = t('connexion.pairButton');
}

pairBtn.addEventListener('click', async () => {
  if (pairingActive) {
    await window.klixa.pairingCancel();
    resetPairingUi();
    pairMessage.className = '';
    pairMessage.textContent = '';
    return;
  }

  pairBtn.disabled = true;
  pairMessage.className = '';
  pairMessage.textContent = t('connexion.generatingCode');
  try {
    const { userCode, expiresInMs } = await window.klixa.pairingStart();
    pairingActive = true;
    pairCodeValue.textContent = userCode;
    pairCode.hidden = false;
    pairMessage.textContent = '';
    startPairCountdown(Date.now() + expiresInMs);
    pairBtn.textContent = t('connexion.cancelButton');
  } catch (error) {
    pairMessage.className = 'error';
    pairMessage.textContent = error.message;
  } finally {
    pairBtn.disabled = false;
  }
});

// Appairage Hue : 100% local (le bridge est appelé par le process main, pas par le
// cloud). Presser le bouton physique du bridge juste avant de cliquer.
huePairBtn.addEventListener('click', async () => {
  const bridgeIp = hueBridgeIp.value.trim();
  const bridgePort = Number.parseInt(hueBridgePort.value || '443', 10);
  if (!bridgeIp) {
    hueMessage.className = 'error';
    hueMessage.textContent = t('hue.missingIp');
    return;
  }
  huePairBtn.disabled = true;
  huePairBtn.textContent = t('common.connecting');
  hueMessage.className = '';
  hueMessage.textContent = t('hue.pairing');
  try {
    setForm(await window.klixa.hueRegister(bridgeIp, bridgePort));
    hueMessage.className = 'ok';
    hueMessage.textContent = t('hue.paired');
    setHueStep(2);
  } catch (error) {
    hueMessage.className = 'error';
    hueMessage.textContent = error.message;
  } finally {
    huePairBtn.disabled = false;
    huePairBtn.textContent = t('hue.pairButton');
  }
});

hueUnpairBtn.addEventListener('click', async () => {
  hueUnpairBtn.disabled = true;
  hueMessage.className = '';
  hueMessage.textContent = '';
  try {
    setForm(await window.klixa.hueDisconnect());
  } finally {
    hueUnpairBtn.disabled = false;
  }
});

disconnectBtn.addEventListener('click', async () => {
  disconnectBtn.disabled = true;
  try {
    setForm(await window.klixa.disconnect());
  } finally {
    disconnectBtn.disabled = false;
  }
});

window.klixa.onPairingStatus(async (statusUpdate) => {
  resetPairingUi();
  if (statusUpdate.phase === 'claimed') {
    pairMessage.className = 'ok';
    pairMessage.textContent = t('connexion.linkedConnecting');
    setForm(await window.klixa.getConfig());
  } else if (statusUpdate.phase === 'expired') {
    pairMessage.className = 'error';
    pairMessage.textContent = t('connexion.linkExpired');
  } else {
    pairMessage.className = 'error';
    pairMessage.textContent = statusUpdate.message || t('connexion.pairingError');
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  // Un bouton "Enregistrer" par page porte data-integration : ca cible directement
  // l'integration a reconfigurer (cf. main.js) sans redemarrer tout le runtime (donc
  // sans couper la liaison cloud). Le clic sur "Connecter" appelle form.requestSubmit()
  // sans designer de submitter : on retombe alors sur pendingConnections, deja au
  // courant de l'integration visee par ce flux-la.
  const button = event.submitter;
  if (button) button.disabled = true;
  message.className = '';
  message.textContent = t('common.saving');
  const data = Object.fromEntries(new FormData(form));
  for (const checkbox of form.querySelectorAll('input[name][type=checkbox]')) data[checkbox.name] = checkbox.checked;
  if (data.SB_PORT) data.SB_PORT = String(Number(data.SB_PORT));
  if (data.OBS_WS_PORT) data.OBS_WS_PORT = String(Number(data.OBS_WS_PORT));
  // Un champ secret encore verrouille (masque) n'a pas ete modifie : ne pas envoyer
  // le masque factice, sinon il ecraserait le vrai secret stocke.
  for (const field of secretFields) {
    if (field.input.dataset.masked === 'true') delete data[field.input.name];
  }
  const integrationId = button?.dataset.integration || (pendingConnections.size === 1 ? [...pendingConnections][0] : undefined);
  try {
    const result = await window.klixa.saveConfig(data, integrationId);
    setForm(result);
    // Fin de l'assistant Hue : on affiche le compte rendu de ce qui vient d'être enregistré
    // plutôt que de laisser l'utilisateur sur l'étape 3.
    if (integrationId === 'hue') showHueRecap();
    if (!obsEnabled.checked) pendingConnections.delete('obs');
    if (!streamerbotEnabled.checked) pendingConnections.delete('streamerbot');
    // Pare-feu pas configurable automatiquement (refus UAC, etc.) : la config est
    // quand même enregistrée (cf. main.js), mais le streamer doit le savoir plutôt
    // qu'un "Enregistré" silencieux qui masquerait un appareil LAN injoignable.
    if (result.firewallWarning) {
      message.className = 'error';
      message.textContent = result.firewallWarning;
    } else {
      message.className = 'ok';
      message.textContent = t('common.saved');
    }
  } catch (error) {
    pendingConnections.clear();
    renderIntegrationStatus();
    message.className = 'error';
    message.textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
});
