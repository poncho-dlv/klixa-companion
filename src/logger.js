import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

let logFilePath = null;
// LOG_FORMAT=json : une ligne JSON par entrée (collecte par un agent de logs en mode
// headless). Texte lisible par défaut, notamment pour le fichier de l'app de bureau.
// Lu à chaque ligne : le .env est chargé par config.js, parfois après ce module.
let formatOverride = null;

export function setLogFormat(format) {
  formatOverride = format;
}

function useJson() {
  return (formatOverride ?? process.env.LOG_FORMAT) === 'json';
}

export function setLogFile(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  logFilePath = filePath;
}

function ts() {
  return new Date().toISOString();
}

function withoutEmoji(value) {
  return String(value)
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE0E\uFE0F]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatJson(level, scope, msg, extra) {
  const entry = { ts: ts(), level: level.toLowerCase(), scope, msg: withoutEmoji(msg) };
  if (extra !== undefined) entry.extra = extra instanceof Error ? { message: extra.message, code: extra.code } : extra;
  try {
    return JSON.stringify(entry);
  } catch {
    return JSON.stringify({ ...entry, extra: String(extra) }); // extra circulaire
  }
}

function format(level, scope, msg, extra) {
  if (useJson()) return formatJson(level, scope, msg, extra);
  const base = `[${ts()}] ${level} [${scope}] ${withoutEmoji(msg)}`;
  if (extra === undefined) return base;
  const details = typeof extra === 'string' ? extra : JSON.stringify(extra);
  return `${base} ${withoutEmoji(details)}`;
}

function write(consoleMethod, line) {
  console[consoleMethod](line);
  if (logFilePath) {
    try { fs.appendFileSync(logFilePath, `${line}\n`); } catch { /* disque indisponible, on garde au moins la console */ }
  }
}

export function createLogger(scope) {
  return {
    info: (msg, extra) => write('log', format('INFO', scope, msg, extra)),
    warn: (msg, extra) => write('warn', format('WARN', scope, msg, extra)),
    error: (msg, extra) => write('error', format('ERROR', scope, msg, extra)),
  };
}
