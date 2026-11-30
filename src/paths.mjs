// Unde stau datele și logurile, după sistem. DATA_DIR și LOG_DIR le schimbă (de ex. în Docker: /data).
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');

export const DATA_DIR = process.env.DATA_DIR
  || (mac ? path.join(home, 'Library/Application Support/ev-charger')
    : win ? path.join(appData, 'ev-charger')
      : path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'ev-charger'));

export const LOG_DIR = process.env.LOG_DIR ?? (
  mac ? path.join(home, 'Library/Logs/ev-charger')
    : win ? path.join(appData, 'ev-charger', 'logs')
      : path.join(process.env.XDG_STATE_HOME || path.join(home, '.local/state'), 'ev-charger'));
