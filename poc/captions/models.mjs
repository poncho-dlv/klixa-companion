// Télécharge les modèles du POC dans `models/` (environ 900 Mo sur le disque).
import { installModels } from './lib/model-store.js';

try {
  await installModels();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
