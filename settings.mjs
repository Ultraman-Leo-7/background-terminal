import { homedir } from 'node:os';
import { join } from 'node:path';

export const host = '127.0.0.1';
export const port = Number(process.env.BACKGROUND_TERMINAL_PORT ?? 48291);
export const dataDir = process.env.BACKGROUND_TERMINAL_HOME
  ?? join(process.env.LOCALAPPDATA ?? homedir(), 'BackgroundTerminal');
export const stateFile = join(dataDir, 'connection.json');
export const protocol = 'background-terminal';
