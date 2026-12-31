// Enregistrement du peripherique « Klixa Camera » aupres de Windows, pour l'utilisateur courant
// (HKCU, sans droits administrateur) : OBS et les autres logiciels de capture le listent alors
// comme une webcam. Un logiciel lance en administrateur ne lit pas ces cles et ne le voit pas.
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const DEVICE_NAME = 'Klixa Camera';
const DLL_NAME = 'klixa-camera.dll';
// Identifiant declare dans native/klixa-camera/src/softcam/softcam.cpp.
const CLASS_ID = '{3735092E-CADC-4403-8964-4D2C3853C6E6}';
const CLASSES = 'HKCU\\Software\\Classes\\CLSID';
const CLASS_KEY = `${CLASSES}\\${CLASS_ID}`;
// Categorie DirectShow des peripheriques de capture video.
const INSTANCE_KEY = `${CLASSES}\\{860BB310-5D01-11d0-BD3B-00A0C911CE86}\\Instance\\${DEVICE_NAME}`;
// Description du filtre (IFilterMapper2) : une sortie video, merite « ne pas utiliser d'office ».
const FILTER_DATA = '02000000000020000100000000000000307069330800000000000000010000000000000000000000307479330000000038000000480000007669647300001000800000AA00389B7100000000000000000000000000000000';

const run = promisify(execFile);
function runReg(args) {
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  return run(reg, args, { windowsHide: true });
}

/**
 * @param {object} options
 * @param {string} options.dllPath DLL livree avec l'application
 * @param {string} options.baseDir dossier des copies enregistrees
 * @param {(args: string[]) => Promise<unknown>} [options.reg] execution de reg.exe (tests)
 */
export function createCameraDevice({ dllPath, baseDir, reg = runReg }) {
  const add = (key, name, type, value) =>
    reg(['add', key, ...(name ? ['/v', name] : ['/ve']), '/t', type, '/d', value, '/f', '/reg:64']);

  // Une copie tenue ouverte par OBS ne se supprime pas : elle le sera au prochain demarrage.
  async function removeCopies(except) {
    const names = await fs.readdir(baseDir).catch(() => []);
    await Promise.all(names.filter((name) => name !== except)
      .map((name) => fs.rm(path.join(baseDir, name), { recursive: true, force: true }).catch(() => {})));
  }

  return {
    /**
     * Enregistre le peripherique (sans effet s'il l'est deja). La DLL enregistree est une copie hors du
     * dossier de l'application : OBS garde la sienne ouverte, ce qui bloquerait les mises a jour.
     * @returns {Promise<string>} chemin de la DLL enregistree
     */
    async install() {
      const content = await fs.readFile(dllPath);
      const version = createHash('sha256').update(content).digest('hex').slice(0, 16);
      const target = path.join(baseDir, version, DLL_NAME);
      const current = await fs.readFile(target).catch(() => null);
      if (!current?.equals(content)) {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
      }
      await add(CLASS_KEY, '', 'REG_SZ', DEVICE_NAME);
      await add(`${CLASS_KEY}\\InprocServer32`, '', 'REG_SZ', target);
      await add(`${CLASS_KEY}\\InprocServer32`, 'ThreadingModel', 'REG_SZ', 'Both');
      await add(INSTANCE_KEY, 'FriendlyName', 'REG_SZ', DEVICE_NAME);
      await add(INSTANCE_KEY, 'CLSID', 'REG_SZ', CLASS_ID);
      await add(INSTANCE_KEY, 'FilterData', 'REG_BINARY', FILTER_DATA);
      await removeCopies(version);
      return target;
    },
    /** Retire le peripherique de la liste des webcams. */
    async remove() {
      // Cle absente : reg.exe repond par une erreur, il n'y a rien a retirer.
      for (const key of [INSTANCE_KEY, CLASS_KEY]) await reg(['delete', key, '/f', '/reg:64']).catch(() => {});
      await removeCopies();
    }
  };
}
