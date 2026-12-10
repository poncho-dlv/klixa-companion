// Garde-fous communs aux serveurs HTTP/WebSocket du compagnon (serveur local +
// /devices/ws, CamSkin). Même rôle que server/ws-upgrade.js côté Klixa.
//
// Tout ce qui est levé dans un écouteur 'request'/'upgrade', et tout event 'error' émis
// par un WebSocket ou un serveur sans écouteur, remonte en `uncaughtException` : en CLI
// le process s'arrête, en desktop `app.quit()` (desktop/main.js). Un seul client local
// (ou un port déjà pris) fermait ainsi tout le compagnon pendant un live.

/**
 * Chemin et paramètres d'une cible de requête. `new URL()` lève sur des cibles qu'un
 * client peut envoyer telles quelles (`//`, `http://[`) : une cible illisible donne `null`,
 * à traiter comme « route inconnue ».
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {URL | null}
 */
export function parseRequestUrl(req) {
  try {
    return new URL(String(req?.url ?? ''), 'http://localhost');
  } catch {
    return null;
  }
}

/**
 * À poser sur CHAQUE WebSocket dès le handshake. `ws` émet 'error' sur une trame
 * invalide (non masquée, trop grosse, UTF-8 cassé…) ; sans écouteur, EventEmitter lève.
 * L'event 'close' suit toujours : c'est lui qui porte le nettoyage.
 *
 * @param {import('ws').WebSocket} ws
 */
export function ignoreSocketErrors(ws) {
  ws.on('error', () => { /* 'close' suivra */ });
}

const REJECTED_CLOSE_TIMEOUT_MS = 5000;

/**
 * Accepte le handshake puis ferme aussitôt avec un code applicatif (4401…), pour que le
 * client lise une raison claire. Le client n'est pas authentifié : la connexion est coupée
 * d'office s'il ne termine pas la fermeture de lui-même.
 *
 * @param {import('ws').WebSocketServer} wss
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} head
 * @param {number} code
 * @param {string} reason
 */
export function acceptThenClose(wss, req, socket, head, code, reason) {
  wss.handleUpgrade(req, socket, head, (ws) => {
    ignoreSocketErrors(ws);
    try {
      ws.close(code, reason);
    } catch {
      // socket déjà fermé
    }
    const timer = setTimeout(() => ws.terminate(), REJECTED_CLOSE_TIMEOUT_MS);
    timer.unref?.();
    ws.once('close', () => clearTimeout(timer));
  });
}
