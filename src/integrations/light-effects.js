// Coordination des effets TEMPORAIRES d'une lampe (clignotement d'alerte, état maintenu
// `holdMs`) avec ses états PERMANENTS (thème). Indépendant de la marque : l'intégration
// fournit `readState(id)` (état actuel lu sur l'appareil, ou null) et `restore(id, state)`.
//
// Règles (chacune répond à un cas où la lampe restait figée en couleur d'alerte ou éteinte) :
// - l'« origine » d'une lampe est l'état à retrouver quand plus aucun effet temporaire ne
//   tourne. Elle est lue UNE fois, au premier effet sur une lampe au repos, et partagée par
//   tous les effets qui se chevauchent : un clignotement qui démarre pendant un autre, ou
//   pendant un maintien, ne relit jamais un état transitoire (rouge ou éteint) ;
// - seul le DERNIER effet qui se termine restaure : vers l'état maintenu si un maintien court
//   encore, sinon vers l'origine. Un maintien qui expire pendant un clignotement ne restaure
//   rien, le clignotement s'en charge à sa fin ;
// - un état permanent appliqué pendant un effet devient la nouvelle origine (et annule le
//   maintien en cours) : l'effet se termine sur lui au lieu de revenir à l'état d'avant ;
// - l'enregistrement d'une lampe reste vivant pendant une restauration en vol : un effet qui
//   démarre à ce moment reprend l'origine connue au lieu de lire un état à moitié restauré.
// Les écritures sur l'appareil restent à la charge de l'appelant (aucune file ici).
import { MAX_HOLD_MS } from './light-utils.js';

/**
 * @param {object} options
 * @param {(id: string) => Promise<object|null>} options.readState
 * @param {(id: string, state: object) => Promise<void>} options.restore
 * @param {(message: string, detail?: string) => void} [options.warn]
 */
export function createLightEffectCoordinator({
  readState,
  restore,
  warn = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  const records = new Map();

  function acquire(id) {
    let record = records.get(id);
    if (!record) {
      record = {
        origin: readState(id).catch((err) => {
          warn(`Etat d'origine illisible pour ${id}`, err?.message);
          return null;
        }),
        override: undefined,
        blinks: 0,
        hold: null,
        pending: 0
      };
      records.set(id, record);
    }
    return record;
  }

  async function originOf(record) {
    const read = await record.origin;
    return record.override !== undefined ? record.override : read;
  }

  function release(id, record) {
    if (record.blinks === 0 && !record.hold && record.pending === 0 && records.get(id) === record) {
      records.delete(id);
    }
  }

  // Restaure `id` vers la cible du moment, puis réapplique un état permanent arrivé pendant
  // l'écriture (sans ça, la restauration partie avant lui l'écraserait).
  async function settle(id, record) {
    record.pending += 1;
    try {
      let target = record.hold ? record.hold.state : await originOf(record);
      for (let attempt = 0; attempt < 3 && target; attempt += 1) {
        try {
          await restore(id, target);
        } catch (err) {
          warn(`Restauration impossible pour ${id}`, err?.message);
          return;
        }
        if (record.blinks > 0) return; // un nouvel effet a repris la main, il restaurera
        const next = record.hold ? record.hold.state : await originOf(record);
        if (next === target) return;
        target = next;
      }
    } finally {
      record.pending -= 1;
      release(id, record);
    }
  }

  return {
    /** Nombre de lampes sous effet temporaire (tests, diagnostic). */
    get size() { return records.size; },

    /**
     * Un état permanent vient d'être demandé pour `id` : il devient l'origine des effets en
     * cours et annule le maintien. À appeler AVANT de l'écrire sur la lampe.
     */
    setPermanent(id, state) {
      const record = records.get(id);
      if (!record) return;
      record.override = state;
      if (record.hold) {
        clearTimer(record.hold.timer);
        record.hold = null;
      }
      release(id, record);
    },

    /**
     * Début d'un clignotement sur `ids`. Renvoie l'origine de chaque lampe (null si illisible :
     * l'appelant l'exclut du clignotement, sinon elle finirait éteinte) et `end()`, à appeler
     * dans un `finally`, qui restaure les lampes dont c'était le dernier effet.
     */
    async beginBlink(ids) {
      const entries = ids.map((id) => {
        const record = acquire(id);
        record.blinks += 1;
        return [id, record];
      });
      const origins = new Map(await Promise.all(entries.map(async ([id, record]) => [id, await originOf(record)])));
      let ended = false;
      return {
        origins,
        async end() {
          if (ended) return;
          ended = true;
          await Promise.all(entries.map(async ([id, record]) => {
            record.blinks -= 1;
            if (record.blinks > 0) return;
            await settle(id, record);
          }));
        }
      };
    },

    /**
     * Maintien : `apply()` écrit l'état temporaire `state` sur `ids` (et renvoie la liste des
     * lampes réellement écrites), puis la lampe retrouve son état d'avant après `holdMs`.
     * Sans origine connue, l'état est appliqué sans restauration (comportement historique).
     * @returns {Promise<string[]>} lampes dont la restauration est armée
     */
    async hold(ids, holdMs, state, apply) {
      const armed = [];
      // Borné : jamais de timer aberrant si un payload arrive d'ailleurs (Klixa borne à 1 h).
      const delay = Math.max(1, Math.min(MAX_HOLD_MS, Math.round(Number(holdMs) || 0)));
      const entries = ids.map((id) => {
        const record = acquire(id);
        record.pending += 1;
        return [id, record];
      });
      try {
        const origins = new Map(await Promise.all(entries.map(async ([id, record]) => [id, await originOf(record)])));
        const written = new Set(await apply());
        for (const [id, record] of entries) {
          if (!written.has(id)) continue;
          if (!origins.get(id) && !record.hold) {
            warn(`Maintien sans restauration pour ${id} : état d'origine inconnu`);
            continue;
          }
          if (record.hold) clearTimer(record.hold.timer);
          const hold = { state, timer: null };
          hold.timer = setTimer(() => {
            if (record.hold !== hold) return;
            record.hold = null;
            // Un clignotement en cours restaurera à sa fin : rien à faire maintenant.
            if (record.blinks > 0) {
              release(id, record);
              return;
            }
            settle(id, record).catch(() => {});
          }, delay);
          hold.timer?.unref?.();
          record.hold = hold;
          armed.push(id);
        }
        return armed;
      } finally {
        for (const [id, record] of entries) {
          record.pending -= 1;
          release(id, record);
        }
      }
    },

    /**
     * Arrêt de l'intégration (réglages réenregistrés, bridge dissocié, fermeture de l'app) :
     * les maintiens en cours sont restaurés TOUT DE SUITE au lieu d'être abandonnés, sinon
     * la lampe restait dans l'état temporaire pour toujours. Un clignotement en cours se
     * restaure lui-même à sa fin. Attente bornée à `timeoutMs` (l'app ne doit pas pendre à
     * la fermeture sur un bridge muet).
     */
    async releaseHolds({ timeoutMs = 3000 } = {}) {
      const restores = [];
      for (const [id, record] of records) {
        if (!record.hold) continue;
        clearTimer(record.hold.timer);
        record.hold = null;
        if (record.blinks > 0) continue;
        restores.push(settle(id, record));
      }
      if (restores.length === 0) return;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimer(resolve, Math.max(1, timeoutMs));
        timer?.unref?.();
      });
      await Promise.race([Promise.allSettled(restores), deadline]);
      clearTimer(timer);
    },

    /** Arrêt sans restauration : plus aucune restauration programmée. */
    clear() {
      for (const record of records.values()) {
        if (record.hold) clearTimer(record.hold.timer);
        record.hold = null;
      }
      records.clear();
    }
  };
}
