// Client HTTP/WebSocket brut pour les tests de robustesse : envoie des cibles et des
// trames qu'un client `ws` ou un navigateur refuserait de produire (`//`, trame non
// masquée…). Un serveur qui lève sur ces entrées fait échouer le fichier de test par
// exception non capturée, comme il fermait le compagnon.
import net from 'node:net';

// Clé d'exemple de la RFC 6455, pas un secret.
const HANDSHAKE_KEY = 'dGhlIHNhbXBsZSBub25jZQ=='; // gitleaks:allow

/**
 * Ouvre une connexion, envoie une requête d'upgrade WebSocket vers `target`, attend la
 * réponse HTTP puis, si elle est 101, envoie `frame`. Résout quand le serveur ferme.
 */
export function rawUpgrade(port, target, { headers = {}, frame = null } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = Buffer.alloc(0);
    let status = null;
    const timer = setTimeout(() => {
      socket.destroy();
      resolve({ status, closedByServer: false });
    }, 3000);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (status === null && response.includes('\r\n\r\n')) {
        status = Number(response.toString('latin1').split(' ')[1]);
        if (status === 101 && frame) socket.write(frame);
      }
    });
    socket.on('close', () => {
      clearTimeout(timer);
      resolve({ status, closedByServer: true });
    });
    socket.on('connect', () => {
      const lines = [
        `GET ${target} HTTP/1.1`,
        'Host: 127.0.0.1',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${HANDSHAKE_KEY}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)
      ];
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.once('error', reject);
  });
}

/** Requête HTTP brute (cible envoyée telle quelle). Résout avec le code de statut. */
export function rawGet(port, target) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    socket.on('error', () => resolve(null));
    socket.on('data', (chunk) => { response += chunk.toString('latin1'); });
    socket.on('close', () => resolve(Number(response.split(' ')[1]) || null));
    socket.on('connect', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
  });
}

/** Trame texte NON masquée : un serveur doit la refuser (RFC 6455 §5.1). */
export const UNMASKED_TEXT_FRAME = Buffer.from([0x81, 0x02, 0x68, 0x69]);

/** Trame texte masquée annonçant une longueur de `size` octets (en-tête 64 bits). */
export function oversizedFrameHeader(size) {
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(size), 2);
  return header; // masque à zéro (octets 10-13), aucun corps : la longueur suffit à `ws`
}
