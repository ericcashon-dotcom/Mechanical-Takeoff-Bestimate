/**
 * The log file (docs/ARCHITECTURE.md sections 7 and 13): `<userData>\logs\main.log`, written
 * by the main process only. Errors of the page are forwarded here through `shell.log`.
 *
 * Lines are appended synchronously: the volume is tiny, and a line written just before a
 * crash must be on disk. A message never spans lines (line breaks and control characters
 * are escaped), so a page cannot forge a log line. Files are capped: when `main.log` passes
 * `LOG_MAX_BYTES` it becomes `main.1.log`, and `LOG_FILES_KEPT` files are kept in all.
 *
 * Logging must never take the program down: every file error is swallowed.
 */
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import type { LogLevel } from '../shared/ipc';

/** Named constants of section 7; provisional. */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_FILES_KEPT = 3;
export const LOG_FILE_NAME = 'main.log';

export interface Logger {
  log(level: LogLevel, source: string, message: string): void;
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  /** The file being written, for display ("where the log file is"). */
  readonly file: string;
}

/** One line: no line breaks, no control characters. */
export function sanitizeLogMessage(message: string): string {
  let out = '';
  for (const ch of message) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

export function formatLogLine(at: Date, level: LogLevel, source: string, message: string): string {
  return `${at.toISOString()} ${level.toUpperCase().padEnd(5)} [${sanitizeLogMessage(source)}] ${sanitizeLogMessage(message)}\n`;
}

/** An error as text for the log: its stack when it has one. */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
  return typeof err === 'string' ? err : JSON.stringify(err);
}

export interface FileLoggerOptions {
  readonly maxBytes?: number;
  readonly filesKept?: number;
  readonly now?: () => Date;
  /** Also write each line here (the terminal, when the program is run from one). */
  readonly echo?: (line: string) => void;
}

function rotatedName(dir: string, index: number): string {
  return nodePath.join(dir, index === 0 ? LOG_FILE_NAME : `main.${String(index)}.log`);
}

function rotate(dir: string, filesKept: number): void {
  // main.(N-1).log is dropped, each older file moves up one, main.log becomes main.1.log.
  for (let i = filesKept - 1; i >= 1; i--) {
    try {
      nodeFs.renameSync(rotatedName(dir, i - 1), rotatedName(dir, i));
    } catch {
      // the file is not there, or is held open by another program: keep going
    }
  }
}

export function createFileLogger(logsDir: string, options: FileLoggerOptions = {}): Logger {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const filesKept = Math.max(1, options.filesKept ?? LOG_FILES_KEPT);
  const now = options.now ?? (() => new Date());
  const file = rotatedName(logsDir, 0);
  let size = 0;
  let usable = true;
  try {
    nodeFs.mkdirSync(logsDir, { recursive: true });
    size = nodeFs.statSync(file).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') usable = false;
  }

  const log = (level: LogLevel, source: string, message: string): void => {
    const line = formatLogLine(now(), level, source, message);
    options.echo?.(line);
    if (!usable) return;
    try {
      const bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > maxBytes) {
        rotate(logsDir, filesKept);
        size = 0;
      }
      nodeFs.appendFileSync(file, line);
      size += bytes;
    } catch {
      // Never let logging break the program.
    }
  };

  return {
    log,
    debug: (message) => log('debug', 'main', message),
    info: (message) => log('info', 'main', message),
    warn: (message) => log('warn', 'main', message),
    error: (message) => log('error', 'main', message),
    file,
  };
}
