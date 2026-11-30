import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import jsonc from 'jsonc-parser';

// Match the two built-in Windows Terminal profiles, even if they were renamed.
const profileGuid = {
  powershell: '{61c54bbd-c2c6-5271-96e7-009a87ff44bf}',
  cmd: '{0caa0dad-35be-5f56-a8ff-afceeeaa6101}',
};
const settingsPaths = [
  'Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json',
  'Microsoft/Windows Terminal/settings.json',
  'Packages/Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe/LocalState/settings.json',
  'Packages/Microsoft.WindowsTerminalCanary_8wekyb3d8bbwe/LocalState/settings.json',
];
const defaultHistorySize = 9001;
const maxHistorySize = 32767;

function historySize(value) {
  if (Number.isInteger(value) && value >= 0) return Math.min(value, maxHistorySize);
}

export function windowsTerminalScrollback(shell) {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return defaultHistorySize;

  for (const path of settingsPaths) {
    let contents;
    try {
      contents = readFileSync(join(localAppData, path), 'utf8');
    } catch {
      continue;
    }

    const errors = [];
    const settings = jsonc.parse(contents.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
    if (errors.length || !settings || typeof settings !== 'object' || Array.isArray(settings)) continue;

    const profiles = settings.profiles;
    const list = Array.isArray(profiles) ? profiles : profiles?.list;
    const profile = Array.isArray(list)
      ? list.find((entry) => typeof entry?.guid === 'string' && entry.guid.toLowerCase() === profileGuid[shell])
      : undefined;

    return historySize(profile?.historySize)
      ?? historySize(profiles?.defaults?.historySize)
      ?? defaultHistorySize;
  }

  return defaultHistorySize;
}
