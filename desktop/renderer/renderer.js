import { t, getLanguage, setLanguage, resolveLanguage } from '../../src/i18n/core.js';
import './select-menu.js';

const form = document.querySelector('#config');
const message = document.querySelector('#message');
const statusLine = document.querySelector('#status');
const statusMessage = document.querySelector('#statusMessage');
const statusClock = document.querySelector('#statusClock');
const statusDetail = document.querySelector('#statusDetail');
const autoLaunch = document.querySelector('#autoLaunch');
const languageSelect = document.querySelector('#languageSelect');
const themeButtons = [...document.querySelectorAll('[data-theme-choice]')];
const appLayout = document.querySelector('.app-layout');
const pairBtn = document.querySelector('#pairBtn');
const pairCode = document.querySelector('#pairCode');
const pairCodeValue = document.querySelector('#pairCodeValue');
const pairCodeTimer = document.querySelector('#pairCodeTimer');
const pairMessage = document.querySelector('#pairMessage');
const pairSettingsBtn = document.querySelector('#pairSettingsBtn');
const disconnectBtn = document.querySelector('#disconnectBtn');
const linkCard = document.querySelector('#linkCard');
const updateBanner = document.querySelector('#updateBanner');
const updateBannerMessage = document.querySelector('#updateBannerMessage');
const updateInstallBtn = document.querySelector('#updateInstallBtn');
const hueBridgeIp = document.querySelector('#hueBridgeIp');
const hueBridgePort = document.querySelector('#hueBridgePort');
const huePairBtn = document.querySelector('#huePairBtn');
const hueMessage = document.querySelector('#hueMessage');
const hueStatus = document.querySelector('#hueStatus');
const hueQuickToggle = document.querySelector('#hueQuickToggle');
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
const camskinPlateBtn = document.querySelector('#camskinPlateBtn');
const camskinPlateEmpty = document.querySelector('#camskinPlateEmpty');
const camskinImage = document.querySelector('#camskinImage');
const camskinDevice = document.querySelector('#camskinDevice');
const camskinDeviceRow = document.querySelector('#camskinDeviceRow');
const camskinPlateCount = document.querySelector('#camskinPlateCount');
const camskinPlateStatus = document.querySelector('#camskinPlateStatus');
const camskinPreviewStatus = document.querySelector('#camskinPreviewStatus');
const camskinPreviewBtn = document.querySelector('#camskinPreviewBtn');
const camskinTrialBtn = document.querySelector('#camskinTrialBtn');
const captionsStatus = document.querySelector('#captionsStatus');
const captionsMic = document.querySelector('#captionsMic');
const captionsMicHint = document.querySelector('#captionsMicHint');
const captionsObsSource = document.querySelector('#captionsObsSource');
const captionsObsHint = document.querySelector('#captionsObsHint');
const captionsLanguage = document.querySelector('#captionsLanguage');
const captionsKeepText = document.querySelector('#captionsKeepText');
const captionsAutoStart = document.querySelector('#captionsAutoStart');
const captionsNative = document.querySelector('#captionsNative');
const captionsClips = document.querySelector('#captionsClips');
const captionsMessage = document.querySelector('#captionsMessage');
const captionsToggleBtn = document.querySelector('#captionsToggleBtn');
const captionsSessionsBtn = document.querySelector('#captionsSessionsBtn');
const captionsFinals = document.querySelector('#captionsFinals');
const captionsPartial = document.querySelector('#captionsPartial');
const captionsMeasures = document.querySelector('#captionsMeasures');
const summaryEls = new Map([...document.querySelectorAll('[data-summary]')].map((el) => [el.dataset.summary, el]));

// Applique les traductions statiques (attributs data-i18n posés dans index.html) et la
// langue du document. Appelé au chargement puis à chaque changement de langue (cf.
// languageSelect ci-dessous) : les libellés purement statiques (labels, boutons
// "Enregistrer", nav...) sont couverts ici, le reste (statuts, messages dynamiques,
// panneaux générés en JS) est re-rendu séparément par applyLanguage().
function applyStaticTranslations() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel));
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
  // Appairage : écran plein cadre, sans bandeau ni menu.
  appLayout.classList.toggle('is-pairing', id === 'connexion');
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
const FEATURE_PAGES = { devices: 'devices', camskin: 'camskin', captions: 'captions' };

for (const [pid, btn] of navButtons) {
  btn.addEventListener('click', () => { setActivePage(pid); applyPageLocks(); });
}

pairSettingsBtn.addEventListener('click', () => setActivePage('settings'));

setActivePage('connexion');

let lastStatus = { running: false, message: t('status.starting') };
let lastCloudStatus = { connected: false, features: {} };
let lastConfig = {};
let lastIntegrationStatus = null;
const pendingConnections = new Set();

// Label du bandeau : liaison avec Klixa d'abord (c'est là qu'il faut agir), puis « En direct » avec
// la durée. Le live se lit dans OBS : sans OBS connecté, le label reste sur « Connecté ».
let liveStartedAt = null;
let liveTimer = null;

function renderLiveClock() {
  const seconds = Math.max(0, Math.floor((Date.now() - liveStartedAt) / 1000));
  const pad = (value) => String(value).padStart(2, '0');
  statusClock.textContent = `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

function tallyState() {
  if (!lastConfig.CLOUD_WS_URL) return 'notLinked';
  if (!lastCloudStatus.connected || !lastStatus.running) return 'offline';
  return liveStartedAt !== null && lastIntegrationStatus?.obs?.ok ? 'live' : 'connected';
}

function offlineDetail() {
  if (lastCloudStatus.companionOutdated) return t('status.companionOutdated');
  if (lastCloudStatus.serverOutdated) return t('status.serverOutdated');
  if (lastCloudStatus.authError) return t('status.tokenRejected');
  // « Compagnon actif » à côté de « Non connecté » se contredirait.
  return lastStatus.running && !lastStatus.warning ? '' : lastStatus.message;
}

function renderHeaderStatus() {
  const state = tallyState();
  const live = state === 'live';
  statusMessage.textContent = t(`tally.${state}`);
  statusLine.className = `tally tally--${state}`;
  statusDetail.textContent = state === 'offline' ? offlineDetail() : '';
  statusClock.hidden = !live;
  clearInterval(liveTimer);
  if (!live) return;
  renderLiveClock();
  liveTimer = setInterval(renderLiveClock, 1000);
}

function renderLiveStatus(startedAt) {
  liveStartedAt = startedAt;
  renderHeaderStatus();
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
  linkCard.hidden = !linked;
  renderHeaderStatus();
  // Rien à faire sur cette page une fois lié ("Déconnecter" est dans Paramètres) :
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
    // Nom complet au survol : le menu n'en montre qu'une version courte, ou l'icône seule.
    btn.title = t(`pages.${pid}.title`);
    btn.toggleAttribute('data-premium', lock === 'premium');
    if (lock === 'premium') btn.title += ` (${t('nav.premiumBadge')})`;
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

// Bandeau d'état d'une page : aplat de la couleur de la page seulement quand ça marche (`ok`).
function renderSummary(element, state, text, detail = '') {
  const summary = element.closest('.summary');
  summary.classList.toggle('is-on', state === 'ok');
  summary.classList.toggle('is-error', state === 'error');
  element.textContent = text;
  summary.querySelector('small').textContent = detail;
}

// Pastilles du menu : mêmes états que les cartes, visibles depuis toutes les pages.
function renderNavStates() {
  for (const id of ['obs', 'streamerbot', 'hue', 'camskin']) {
    const entry = lastIntegrationStatus?.[id];
    const activeState = entry?.ok ? 'ok' : 'error';
    navButtons.get(id).dataset.state = entry ? activeState : 'off';
  }
  navButtons.get('devices').dataset.state = lastConnectedDevices.length > 0 ? 'ok' : 'off';
  navButtons.get('captions').dataset.state = captionsNavState();
}

// Vignette d'une ligne de liste : icône du sprite (index.html) sur un aplat de famille.
const SVG_NS = 'http://www.w3.org/2000/svg';
function createTile(icon, family) {
  const tile = document.createElement('span');
  tile.className = `tile tile--${family}`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${icon}`);
  svg.appendChild(use);
  tile.appendChild(svg);
  return tile;
}

function isHueEnabled() {
  return lastConfig.HUE_ENABLED !== false && lastConfig.HUE_ENABLED !== 'false';
}

function hueSavedSummary() {
  if (!hasSavedHueSelection()) return '';
  return t('hue.summarySelected', { count: parseHueIds(lastConfig.HUE_LIGHT_IDS).length });
}

function renderHueUi() {
  const enabled = isHueEnabled();
  const paired = Boolean(lastConfig.HUE_APP_KEY_CONFIGURED);
  const connected = Boolean(lastIntegrationStatus?.hue?.ok);
  huePairBtn.hidden = paired;
  hueUnpairBtn.hidden = !paired;
  hueBridgeIp.readOnly = connected;
  hueBridgePort.readOnly = connected;

  if (!enabled) renderSummary(hueStatus, '', t('common.disabled'), t('summary.disabledHint'));
  else if (connected) renderSummary(hueStatus, 'ok', t('summary.hue'), hueSavedSummary());
  else renderSummary(hueStatus, paired ? 'error' : '', t('common.notConnected'), (paired && lastIntegrationStatus?.hue?.error) || '');
  hueQuickToggle.checked = enabled;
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
    line.append(checkbox, createTile('lamp', 'yellow'), name, kind);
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
  line.append(createTile('lamp', 'yellow'), name);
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
  // Pendant l'assistant, l'activation se choisit à sa dernière étape.
  hueQuickToggle.hidden = !showRecap;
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

// Ligne de liste : vignette, puis nom et précision l'un sous l'autre.
function lampLine({ title, meta }) {
  const li = document.createElement('li');
  li.className = 'lamp-row';
  const line = document.createElement('div');
  line.className = 'lamp-line';
  const titleEl = document.createElement('span');
  titleEl.className = 'lamp-label';
  titleEl.textContent = title;
  const metaEl = document.createElement('span');
  metaEl.className = 'lamp-meta';
  metaEl.textContent = meta;
  const text = document.createElement('div');
  text.className = 'lamp-text';
  text.append(titleEl, metaEl);
  line.append(createTile('plug', 'mint'), text);
  li.appendChild(line);
  return { li, line };
}

// Ligne de liste avec action : vignette, nom et précision l'un sous l'autre, bouton à droite.
function lampRow({ title, meta, buttonLabel, onClick }) {
  const { li, line } = lampLine({ title, meta });
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'danger';
  button.textContent = buttonLabel;
  button.addEventListener('click', onClick);
  const actions = document.createElement('div');
  actions.className = 'lamp-actions';
  actions.appendChild(button);
  line.appendChild(actions);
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
  // lampLine() et pas lampRow() : cette liste n'a aucune action par ligne (contrairement
  // aux tokens ci-dessus).
  for (const device of lastConnectedDevices) {
    const elementLabels = (device.elements || []).map((el) => el.name || el.id).join(', ');
    const { li } = lampLine({ title: device.name || device.deviceId, meta: elementLabels || t('devices.noElements') });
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
  renderNavStates();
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

// ── Sous-titres en direct (page d'essai) : le processus principal tient l'état (modèle, moteur,
// micro) et le pousse ici ; cette page ne fait que l'afficher et envoyer les choix du streamer.
const CAPTIONS_KEPT_FINALS = 6;
let captionsState = null;
let captionsBusy = false;

function captionsNavState() {
  if (captionsState?.phase === 'listening') return 'ok';
  return captionsState?.phase === 'error' ? 'error' : 'off';
}

function captionsNumber(value, digits = 0) {
  return Number(value || 0).toLocaleString(getLanguage(), { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function captionsStatusText(state) {
  if (state.phase === 'downloading') return t('captions.status.downloading', { percent: Math.round((state.progress || 0) * 100) });
  if (state.phase === 'idle' && !state.modelsReady) return t('captions.status.modelMissing', { size: state.modelsMb });
  if (state.phase === 'listening' && state.paused) return t('captions.status.paused');
  return t(`captions.status.${state.phase}`);
}

// Ce que « Automatique » ouvrira : le micro d'OBS s'il est sur ce PC, sinon celui du système.
function captionsMicHintText(state) {
  if (state.microphone.source === 'chosen') return '';
  if (state.microphone.source === 'obs') return t('captions.micFromObs', { label: state.microphone.label });
  const obsDevice = state.obsMicrophone?.deviceName;
  return obsDevice ? t('captions.micObsMissing', { label: obsDevice }) : t('captions.micSystem');
}

// Source d'OBS suivie pour la pause : dit laquelle « Automatique » a trouvée, ou qu'il n'y en a pas.
function captionsObsHintText(state) {
  if (state.obsSource !== 'auto') return '';
  if (!state.obsSources.length) return t('captions.obsUnavailable');
  return state.followedSource ? t('captions.obsFollowed', { name: state.followedSource }) : t('captions.obsNoMatch');
}

function renderCaptionsObsSource(state) {
  const signature = JSON.stringify([getLanguage(), state.obsSources]);
  if (captionsObsSource.dataset.signature !== signature) {
    captionsObsSource.dataset.signature = signature;
    captionsObsSource.replaceChildren(
      new Option(t('captions.obsSourceAuto'), 'auto'),
      new Option(t('captions.obsSourceNone'), 'none'),
      ...state.obsSources.map((name) => new Option(name, name))
    );
  }
  // Source choisie puis retirée d'OBS : affichée comme « Automatique », le choix reste enregistré.
  const shown = [...captionsObsSource.options].some((option) => option.value === state.obsSource) ? state.obsSource : 'auto';
  if (captionsObsSource.value !== shown) captionsObsSource.value = shown;
  captionsObsHint.textContent = captionsObsHintText(state);
}

function renderCaptionsMeasures(stats) {
  const rows = stats ? [
    ['median', t('captions.secondsValue', { value: captionsNumber(stats.latencyMedianMs / 1000, 1) })],
    ['p90', t('captions.secondsValue', { value: captionsNumber(stats.latencyP90Ms / 1000, 1) })],
    ['cpu', t('captions.cpuValue', { value: captionsNumber(stats.cpuPercentOfOneCore) })],
    ['memory', t('captions.memoryValue', { value: captionsNumber(stats.memoryMb) })],
    ['sentences', captionsNumber(stats.segments)]
  ] : [];
  captionsMeasures.replaceChildren(...rows.map(([key, value]) => {
    const li = document.createElement('li');
    li.className = 'lamp-row';
    const line = document.createElement('div');
    line.className = 'lamp-line';
    const label = document.createElement('span');
    label.className = 'lamp-label';
    label.textContent = t(`captions.measures.${key}`);
    const meta = document.createElement('span');
    meta.className = 'lamp-meta';
    meta.textContent = value;
    line.append(label, meta);
    li.appendChild(line);
    return li;
  }));
  captionsMeasures.closest('.card').hidden = rows.length === 0;
}

// Interrupteur du bandeau = démarrage avec la diffusion, pas l'écoute en cours : on le dit à l'arrêt.
function captionsSummaryDetail(state, active) {
  if (active) return state.microphone.source === 'chosen' ? '' : captionsMicHintText(state);
  return t(state.autoStart ? 'captions.autoStartHint' : 'summary.disabledHint');
}

function renderCaptions() {
  const state = captionsState;
  if (!state) return;
  const active = state.phase !== 'idle' && state.phase !== 'error';
  const listening = state.phase === 'listening' && !state.paused;
  const stateClass = listening ? 'ok' : state.phase === 'error' ? 'error' : '';
  renderSummary(captionsStatus, stateClass, captionsStatusText(state), captionsSummaryDetail(state, active));
  captionsMessage.textContent = state.phase === 'error' ? state.error : '';

  const chosenId = state.microphone.source === 'chosen' ? state.microphone.deviceId : '';
  // Liste refaite seulement si elle a changé : l'état arrive chaque seconde pendant l'écoute, et
  // refaire les options refermerait la liste sous le curseur.
  const micSignature = JSON.stringify([getLanguage(), state.microphones]);
  if (captionsMic.dataset.signature !== micSignature) {
    captionsMic.dataset.signature = micSignature;
    captionsMic.replaceChildren(
      new Option(t('captions.microphoneAuto'), ''),
      ...state.microphones.map((device) => new Option(device.label, device.deviceId))
    );
  }
  if (captionsMic.value !== chosenId) captionsMic.value = chosenId;
  captionsMicHint.textContent = captionsMicHintText(state);
  renderCaptionsObsSource(state);

  if (captionsLanguage.options.length !== state.languages.length) {
    captionsLanguage.replaceChildren(...state.languages.map((code) => new Option(t(`captions.languages.${code}`), code)));
  }
  if (captionsLanguage.value !== state.language) captionsLanguage.value = state.language;
  // La langue est donnée au moteur au démarrage : pas de changement en cours d'écoute.
  captionsLanguage.disabled = active;
  captionsKeepText.checked = state.keepText;
  captionsKeepText.disabled = active;
  captionsAutoStart.checked = state.autoStart;
  captionsNative.checked = state.nativeCaptions;
  captionsClips.checked = state.clipsData;
  // Donné au moteur au démarrage : pas de changement en cours d'écoute.
  captionsClips.disabled = active;

  captionsToggleBtn.textContent = t(active ? 'captions.stop' : 'captions.start');
  captionsSessionsBtn.hidden = !state.keepText;
  captionsToggleBtn.classList.toggle('primary', !active);
  captionsToggleBtn.disabled = captionsBusy || state.phase === 'stopping';
  if (!captionsFinals.children.length && !captionsPartial.textContent) captionsPartial.textContent = t('captions.noText');
  renderCaptionsMeasures(state.stats);
  renderNavStates();
}

function applyCaptionsState(state) {
  captionsState = state;
  renderCaptions();
}

function renderCaptionEvent(captionEvent) {
  if (captionEvent.type === 'Captions.Partial') {
    captionsPartial.textContent = captionEvent.text;
    return;
  }
  const li = document.createElement('li');
  li.textContent = captionEvent.text;
  captionsFinals.appendChild(li);
  while (captionsFinals.children.length > CAPTIONS_KEPT_FINALS) captionsFinals.firstElementChild.remove();
  captionsPartial.textContent = '';
}

async function captionsCall(action) {
  captionsBusy = true;
  renderCaptions();
  try {
    applyCaptionsState(await action());
  } catch (error) {
    captionsMessage.textContent = ipcErrorMessage(error);
  } finally {
    captionsBusy = false;
    renderCaptions();
  }
}

captionsToggleBtn.addEventListener('click', () => {
  const active = captionsState && captionsState.phase !== 'idle' && captionsState.phase !== 'error';
  if (!active) {
    captionsFinals.replaceChildren();
    captionsPartial.textContent = '';
  }
  captionsCall(() => (active ? window.klixa.captionsStop() : window.klixa.captionsStart()));
});
// La valeur choisie est lue AVANT captionsCall : son premier rendu remet chaque champ à la valeur
// enregistrée, et le choix du streamer serait perdu avant d'être envoyé.
function saveCaptionsPref(prefs) {
  captionsCall(() => window.klixa.captionsSetPrefs(prefs));
}
captionsMic.addEventListener('change', () => saveCaptionsPref({ microphoneId: captionsMic.value }));
captionsLanguage.addEventListener('change', () => saveCaptionsPref({ language: captionsLanguage.value }));
captionsObsSource.addEventListener('change', () => saveCaptionsPref({ obsSource: captionsObsSource.value }));
captionsKeepText.addEventListener('change', () => saveCaptionsPref({ keepText: captionsKeepText.checked }));
captionsAutoStart.addEventListener('change', () => saveCaptionsPref({ autoStart: captionsAutoStart.checked }));
captionsNative.addEventListener('change', () => saveCaptionsPref({ nativeCaptions: captionsNative.checked }));
captionsClips.addEventListener('change', () => saveCaptionsPref({ clipsData: captionsClips.checked }));
captionsSessionsBtn.addEventListener('click', () => window.klixa.captionsOpenTranscripts());
// Micros du PC et micro d'OBS relus à chaque visite de la page (un micro a pu être branché).
navButtons.get('captions').addEventListener('click', () => window.klixa.captionsRefresh().then(applyCaptionsState, () => {}));
window.klixa.onCaptionsState(applyCaptionsState);
window.klixa.onCaptionsEvent(renderCaptionEvent);
window.klixa.captionsState().then(applyCaptionsState, () => {});

// Statut connecte/deconnecte en direct par integration (OBS, Streamer.bot, fumee),
// pousse par polling depuis le process main (cf. onIntegrationStatus). Absence de
// cle = integration desactivee dans la config ; lastIntegrationStatus null = pas
// encore recu le premier statut depuis le dernier (re)demarrage du runtime.
function integrationAddress(id) {
  const fields = INTEGRATION_PLAIN_FIELDS[id];
  return fields ? fields.map((field) => field.value || field.placeholder).join(':') : '';
}

function renderIntegrationStatus() {
  for (const [id, el] of summaryEls) {
    const entry = lastIntegrationStatus?.[id];
    if (entry?.ok) {
      renderSummary(el, 'ok', t(`summary.${id}`), integrationAddress(id));
    } else if (entry) {
      renderSummary(el, 'error', t('common.notConnected'), entry.error || '');
    } else {
      const saved = lastConfig[INTEGRATION_ENABLED_KEYS[id]];
      const disabled = saved === false || saved === 'false';
      if (disabled) renderSummary(el, '', t('common.disabled'), t('summary.disabledHint'));
      else renderSummary(el, '', t(lastIntegrationStatus === null ? 'common.checking' : 'common.notConnected'));
    }
  }
  renderNavStates();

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
  renderHeaderStatus();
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

// Aperçu en direct (caméra, ou skin en cours) et photo du décor vide, prise après un compte à rebours.
const PREVIEW_INTERVAL_MS = 60;
let platePhase = 'idle'; // idle | opening | countdown | failed
let plateThumbnail = '';
let previewOn = false;
let previewRunning = false;
let previewImage = '';
// Caméra prise par un autre logiciel, ou skins désactivés.
let previewFailed = false;
// Skin essayé depuis un fichier : son nom, et où en est son chargement (trialStatus, tracker.js).
let trialName = '';
let trialState = '';
function renderPreviewStatus(busy) {
  const trial = trialState === 'failed' || (previewOn && trialName) ? trialState : '';
  const cameraFailed = previewOn && previewFailed;
  let text = '';
  if (cameraFailed) text = t('camskin.previewFailed');
  else if (trial && !busy) text = t(`camskin.trial_${trial}`, { name: trialName });
  camskinPreviewStatus.textContent = text;
  camskinPreviewStatus.classList.toggle('error', cameraFailed || trial === 'failed');
}

function renderPlate() {
  const busy = platePhase === 'opening' || platePhase === 'countdown';
  const image = previewOn || busy ? previewImage : plateThumbnail;
  camskinImage.hidden = !image;
  camskinPlateEmpty.toggleAttribute('hidden', Boolean(image));
  if (image) camskinImage.src = image;
  camskinPlateCount.hidden = platePhase !== 'countdown';
  camskinPlateBtn.disabled = busy;
  camskinPlateBtn.textContent = t(plateThumbnail ? 'camskin.plateRetake' : 'camskin.plateTake');
  camskinPreviewBtn.disabled = busy;
  camskinPreviewBtn.textContent = t(previewOn ? 'camskin.previewStop' : 'camskin.previewStart');
  camskinDeviceRow.hidden = !(previewOn && camskinDevice.options.length > 0);
  camskinTrialBtn.disabled = busy;
  camskinTrialBtn.textContent = t(trialName ? 'camskin.trialStop' : 'camskin.trialStart');
  renderPreviewStatus(busy);
  const failed = platePhase === 'failed';
  const status = { opening: 'plateOpening', countdown: 'plateLeave', failed: 'plateFailed' }[platePhase]
    ?? (plateThumbnail ? 'plateHint' : 'plateMissing');
  camskinPlateStatus.textContent = t(`camskin.${status}`);
  camskinPlateStatus.classList.toggle('error', failed);
}

function renderCameras({ cameras, camera }) {
  const known = [...camskinDevice.options].map((option) => option.value).join();
  if (known !== cameras.map(({ id }) => id).join()) {
    camskinDevice.replaceChildren(...cameras.map(({ id, label }) => new Option(label, id)));
  }
  if (document.activeElement !== camskinDevice) camskinDevice.value = camera;
}

// Images demandées une à une : quitter la page ou fermer la fenêtre arrête l'aperçu et libère la caméra.
async function runPreview() {
  if (previewRunning) return;
  previewRunning = true;
  const wanted = () => previewOn || platePhase === 'opening' || platePhase === 'countdown';
  try {
    while (wanted()) {
      if (previewOn && (activePage !== 'camskin' || document.hidden)) {
        previewOn = false;
        continue;
      }
      const frame = await window.klixa.camskinPreview();
      previewImage = frame.image;
      previewFailed = frame.failed;
      if (trialName) trialState = frame.trial || 'loading';
      renderCameras(frame);
      renderPlate();
      await new Promise((resolve) => setTimeout(resolve, PREVIEW_INTERVAL_MS));
    }
  } catch {
    // Fenêtre de suivi fermée (skins désactivés, réglages enregistrés) : l'aperçu s'arrête.
    if (previewOn) platePhase = 'failed';
    previewOn = false;
  }
  previewRunning = false;
  previewImage = '';
  renderPlate();
}

camskinPreviewBtn.addEventListener('click', () => {
  previewOn = !previewOn;
  platePhase = 'idle';
  if (!trialName) trialState = '';
  renderPlate();
  runPreview();
});
camskinTrialBtn.addEventListener('click', async () => {
  platePhase = 'idle';
  if (trialName) {
    trialName = '';
    trialState = '';
    await window.klixa.camskinStopTrial();
  } else {
    const result = await window.klixa.camskinTry();
    if (result.canceled) return;
    trialName = result.ok ? result.name : '';
    trialState = result.ok ? 'loading' : 'failed';
    if (result.ok) previewOn = true;
  }
  renderPlate();
  runPreview();
});
camskinDevice.addEventListener('change', () => {
  window.klixa.camskinSelectCamera(camskinDevice.value);
  camskinDevice.blur();
});
window.klixa.onCamskinPlateCountdown((left) => {
  platePhase = 'countdown';
  camskinPlateCount.textContent = left;
  renderPlate();
});
camskinPlateBtn.addEventListener('click', async () => {
  platePhase = 'opening';
  if (!trialName) trialState = '';
  renderPlate();
  runPreview();
  const result = await window.klixa.camskinTakePlate();
  platePhase = result.ok ? 'idle' : 'failed';
  if (result.ok) {
    plateThumbnail = result.thumbnail;
    // La photo prise se montre à la place du direct.
    previewOn = false;
  }
  renderPlate();
});
window.klixa.camskinPlate().then((thumbnail) => {
  plateThumbnail = thumbnail;
  renderPlate();
});

function setForm(config) {
  lastConfig = config;
  configLoaded = true;
  for (const field of form.elements) {
    if (!field.name) continue;
    // Une case est cochée tant que la config ne dit pas non.
    if (field.type === 'checkbox') field.checked = config[field.name] !== false && config[field.name] !== 'false';
    else if (config[field.name] !== undefined) field.value = config[field.name];
  }
  autoLaunch.checked = Boolean(config.AUTO_LAUNCH);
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
  renderCaptions();
  renderPlate();
  if (lastUpdateState) renderUpdateStatus(lastUpdateState);
  if (!pairingActive) pairBtn.textContent = t('connexion.pairButton');
}

// Thème : appliqué et enregistré tout de suite par theme.js (préférence de ce PC, hors config).
function renderThemeChoice() {
  const choice = window.KlixaTheme.getChoice();
  for (const button of themeButtons) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === choice));
}
for (const button of themeButtons) {
  button.addEventListener('click', () => {
    window.KlixaTheme.setChoice(button.dataset.themeChoice);
    renderThemeChoice();
  });
}
renderThemeChoice();

languageSelect.addEventListener('change', async () => {
  const config = await window.klixa.setLanguage(languageSelect.value);
  lastConfig = { ...lastConfig, LANGUAGE: config.LANGUAGE };
  applyLanguage(resolveLanguage(config.LANGUAGE));
});

Promise.all([
  window.klixa.getConfig(),
  window.klixa.getStatus(),
  window.klixa.getCloudStatus(),
  window.klixa.getIntegrationStatus(),
  window.klixa.getLiveStatus()
]).then(([config, status, cloudStatus, integrationStatus, startedAt]) => {
  liveStartedAt = startedAt;
  applyLanguage(resolveLanguage(config.LANGUAGE));
  setForm(config);
  renderStatus(status);
  renderCloudStatus(cloudStatus);
  renderIntegrationStatusUpdate(integrationStatus);
}).finally(() => {
  // Affichée une fois l'état connu : sinon l'écran d'appairage passerait un instant à chaque
  // ouverture d'un compagnon déjà lié.
  appLayout.hidden = false;
});
window.klixa.onStatus(renderStatus);
window.klixa.onCloudStatus(renderCloudStatus);
window.klixa.onIntegrationStatus(renderIntegrationStatusUpdate);
window.klixa.onLiveStatus(renderLiveStatus);

// Interrupteurs des bandeaux : enregistrés tout de suite, comme avec le bouton « Enregistrer ».
let switchedIntegration = null;
function bindSummarySwitch(id, input, applied = input) {
  input.addEventListener('change', () => {
    applied.checked = input.checked;
    if (!form.reportValidity()) {
      input.checked = !input.checked;
      applied.checked = input.checked;
      return;
    }
    switchedIntegration = id;
    form.requestSubmit();
  });
}
bindSummarySwitch('obs', obsEnabled);
bindSummarySwitch('streamerbot', streamerbotEnabled);
bindSummarySwitch('camskin', form.elements.CAMSKIN_ENABLED);
bindSummarySwitch('hue', hueQuickToggle, form.elements.HUE_ENABLED);

// Enregistrement refusé : les interrupteurs reviennent à ce qui est réellement enregistré.
function restoreSummarySwitches() {
  for (const name of Object.values(INTEGRATION_ENABLED_KEYS)) {
    form.elements[name].checked = lastConfig[name] !== false && lastConfig[name] !== 'false';
  }
  hueQuickToggle.checked = isHueEnabled();
  if (hueView === 'recap') form.elements.HUE_ENABLED.checked = isHueEnabled();
}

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

// Un chiffre par case ; le code entier reste lisible d'un bloc par un lecteur d'écran.
function renderPairCode(code) {
  pairCodeValue.setAttribute('role', 'img');
  pairCodeValue.setAttribute('aria-label', code);
  pairCodeValue.replaceChildren(...[...code].map((digit) => {
    const box = document.createElement('span');
    box.textContent = digit;
    return box;
  }));
}

function resetPairingUi() {
  pairingActive = false;
  pairCode.hidden = true;
  pairCodeValue.textContent = '';
  pairCodeTimer.textContent = '';
  stopPairCountdown();
  pairBtn.disabled = false;
  pairBtn.textContent = t('connexion.pairButton');
  pairBtn.classList.add('primary');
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
    renderPairCode(userCode);
    pairCode.hidden = false;
    pairMessage.textContent = '';
    startPairCountdown(Date.now() + expiresInMs);
    pairBtn.textContent = t('connexion.cancelButton');
    pairBtn.classList.remove('primary');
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
  const switched = switchedIntegration;
  switchedIntegration = null;
  const integrationId = button?.dataset.integration || switched || (pendingConnections.size === 1 ? [...pendingConnections][0] : undefined);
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
    restoreSummarySwitches();
    renderIntegrationStatus();
    message.className = 'error';
    message.textContent = error.message;
  } finally {
    if (button) button.disabled = false;
  }
});
