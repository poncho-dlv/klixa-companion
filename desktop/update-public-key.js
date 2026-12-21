// Clé publique ed25519 des mises à jour (32 octets bruts, base64), écrite par
// `node scripts/generate-update-keys.mjs`. La clé privée correspondante n'est jamais dans le
// dépôt : secret UPDATE_SIGNING_KEY de l'environnement GitHub `release` (tags v* seulement),
// et copie de sauvegarde hors dépôt chez le mainteneur. La perdre bloquerait les mises à
// jour automatiques de tous les compagnons installés.
// null = pas encore générée : l'app refuse alors toute mise à jour, et la CI refuse de
// signer (elle vérifie chaque signature avec cette clé avant de publier).
export const UPDATE_PUBLIC_KEY = 'DzOKSN3lnkN01gUN4/PaVDWW3Z41WuX84kHeI9VNs3Y=';
