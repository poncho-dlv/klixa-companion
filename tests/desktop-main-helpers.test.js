import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConfig } from '../src/config.js';
import {
  buildElevatedLauncherCommand,
  buildFirewallRemovalScript,
  buildFirewallRuleScript,
  firewallAction,
  isAllowedCloudWsUrl,
  isTrustedRendererUrl,
  parsePort,
  pickFormConfig,
  planRuntimeUpdate,
  resolvePairingBaseUrl
} from '../desktop/main-helpers.js';

test('config:save ne garde que les clés du formulaire', () => {
  const picked = pickFormConfig({
    OBS_WS_HOST: '127.0.0.1',
    HUE_LIGHT_IDS: '["1"]',
    LAN_DEVICES_ENABLED: true,
    CLOUD_WS_URL: 'ws://attaquant/',
    PORT: '1 ; calc',
    FIREWALL_RULE_CONFIGURED: false,
    COMPANION_TOKEN: 'x',
    __proto__: { polluted: true }
  });
  assert.deepEqual(picked, { OBS_WS_HOST: '127.0.0.1', HUE_LIGHT_IDS: '["1"]', LAN_DEVICES_ENABLED: true });
  assert.deepEqual(pickFormConfig(null), {});
});

test('parsePort refuse tout ce qui n’est pas un entier 1-65535', () => {
  assert.equal(parsePort('8786', 1), 8786);
  assert.equal(parsePort(' 443 ', 1), 443);
  for (const value of ['1 ; calc', '0', '65536', '12.5', '', undefined, '-1', '8786\nnetsh']) {
    assert.equal(parsePort(value, 8786), 8786, String(value));
  }
});

test('la règle de pare-feu est limitée aux profils privé/domaine et au sous-réseau local, et propage l’échec de netsh', () => {
  const script = buildFirewallRuleScript(8786);
  assert.match(script, /localport=8786 profile=private,domain remoteip=localsubnet/);
  assert.match(script, /exit \$LASTEXITCODE$/);
  assert.throws(() => buildFirewallRuleScript('1 ; calc'), /Port invalide/);
  assert.match(buildFirewallRemovalScript(), /delete rule name="Klixa Companion \(Appareils LAN\)"/);
});

test('le lanceur élevé propage le code de sortie et double les apostrophes du chemin', () => {
  const command = buildElevatedLauncherCommand("C:\\Users\\D'Angelo\\AppData\\Local\\Temp\\klixa.ps1");
  assert.match(command, /-PassThru/);
  assert.match(command, /exit \$p\.ExitCode$/);
  assert.ok(command.includes("-File \"C:\\Users\\D''Angelo\\AppData\\Local\\Temp\\klixa.ps1\"'"));
  // Une seule chaîne entre apostrophes après -ArgumentList : nombre pair d'apostrophes.
  const argument = command.slice(command.indexOf("-ArgumentList '") + 15, command.lastIndexOf("';"));
  assert.equal(argument.replaceAll("''", '').includes("'"), false);
});

test('firewallAction : création, re-création (port changé ou règle ancienne), suppression', () => {
  assert.equal(firewallAction({ lanDevicesEnabled: true, configured: false, port: 8786 }), 'create');
  assert.equal(firewallAction({ lanDevicesEnabled: true, configured: true, rulePort: '8786', port: 8786 }), null);
  assert.equal(firewallAction({ lanDevicesEnabled: true, configured: true, rulePort: '9000', port: 8786 }), 'create');
  // Règle créée par une version antérieure (tous profils, sans port mémorisé) : refaite.
  assert.equal(firewallAction({ lanDevicesEnabled: true, configured: true, port: 8786 }), 'create');
  assert.equal(firewallAction({ lanDevicesEnabled: false, configured: true, rulePort: '8786', port: 8786 }), 'remove');
  assert.equal(firewallAction({ lanDevicesEnabled: false, configured: false, port: 8786 }), null);
});

function runtimeConfig(values) {
  return createConfig({ NODE_ENV: 'production', ...values });
}

test('planRuntimeUpdate reconfigure aussi les intégrations modifiées depuis une autre page', () => {
  const before = runtimeConfig({ HUE_LIGHT_IDS: '["1"]', CAMSKIN_PORT: '4777' });
  const after = runtimeConfig({ HUE_LIGHT_IDS: '["1","2"]', CAMSKIN_PORT: '4888' });
  assert.deepEqual(planRuntimeUpdate(before, after, 'obs'), { restart: false, integrations: ['obs', 'hue', 'camskin'] });
  assert.deepEqual(planRuntimeUpdate(before, before, 'streamerbot'), { restart: false, integrations: ['streamerbot'] });
});

test('planRuntimeUpdate redémarre le runtime si un réglage hors intégration change, ou hors bouton d’intégration', () => {
  const before = runtimeConfig({ COMPANION_HOST: '127.0.0.1' });
  const after = runtimeConfig({ COMPANION_HOST: '0.0.0.0', COMPANION_LOCAL_TOKEN: 'abc' });
  assert.deepEqual(planRuntimeUpdate(before, after, 'obs'), { restart: true, integrations: [] });
  assert.deepEqual(planRuntimeUpdate(before, before, 'network'), { restart: true, integrations: [] });
  assert.deepEqual(planRuntimeUpdate(before, before, undefined), { restart: true, integrations: [] });
  // Les tokens d'appareils changent hors formulaire : pas de redémarrage pour eux.
  const withTokens = runtimeConfig({ DEVICES_TOKENS_JSON: '{"a":1}' });
  assert.deepEqual(planRuntimeUpdate(before, withTokens, 'obs'), { restart: false, integrations: ['obs'] });
});

test('seule la page packagée de l’IHM est un émetteur IPC de confiance', () => {
  const rendererFile = path.resolve('desktop', 'renderer', 'index.html');
  assert.equal(isTrustedRendererUrl(pathToFileURL(rendererFile).href, rendererFile), true);
  assert.equal(isTrustedRendererUrl(`${pathToFileURL(rendererFile).href}#page`, rendererFile), true);
  assert.equal(isTrustedRendererUrl(pathToFileURL(path.resolve('evil.html')).href, rendererFile), false);
  assert.equal(isTrustedRendererUrl('http://127.0.0.1:4777/tracker.html', rendererFile), false);
  assert.equal(isTrustedRendererUrl(undefined, rendererFile), false);
});

test('URL cloud et instance d’appairage : chiffrées hors boucle locale', () => {
  assert.equal(isAllowedCloudWsUrl('wss://klixa.live/companion'), true);
  assert.equal(isAllowedCloudWsUrl('ws://127.0.0.1:3000/companion'), true);
  assert.equal(isAllowedCloudWsUrl('ws://[::1]:3000/companion'), true);
  assert.equal(isAllowedCloudWsUrl('ws://attaquant.example/companion'), false);
  assert.equal(isAllowedCloudWsUrl('https://klixa.live'), false);
  assert.equal(isAllowedCloudWsUrl(undefined), false);

  assert.equal(resolvePairingBaseUrl('https://klixa.live/'), 'https://klixa.live');
  assert.equal(resolvePairingBaseUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(resolvePairingBaseUrl('http://klixa.example'), null);
  assert.equal(resolvePairingBaseUrl('javascript:alert(1)'), null);
});
