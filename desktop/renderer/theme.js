// Thème de la fenêtre (Automatique / Sombre / Clair), préférence de ce PC en localStorage.
// Même principe que shared/js/console-theme.js côté Klixa : script CLASSIQUE chargé dans le
// <head> avant la feuille de style, pour poser `data-theme` sur <html> avant le premier rendu
// (un module serait différé et ferait clignoter la fenêtre). Expose `window.KlixaTheme`.
(function () {
  'use strict';

  const STORAGE_KEY = 'klixa-companion-theme';
  const CHOICES = ['auto', 'dark', 'light'];
  // Le compagnon a toujours été sombre : sans choix explicite, il le reste.
  const DEFAULT_CHOICE = 'dark';
  const systemLight = window.matchMedia('(prefers-color-scheme: light)');

  function getChoice() {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return CHOICES.includes(saved) ? saved : DEFAULT_CHOICE;
  }

  function apply() {
    const choice = getChoice();
    const systemTheme = systemLight.matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = choice === 'auto' ? systemTheme : choice;
  }

  function setChoice(choice) {
    window.localStorage.setItem(STORAGE_KEY, CHOICES.includes(choice) ? choice : DEFAULT_CHOICE);
    apply();
  }

  apply();
  systemLight.addEventListener('change', apply);

  window.KlixaTheme = { getChoice, setChoice };
}());
