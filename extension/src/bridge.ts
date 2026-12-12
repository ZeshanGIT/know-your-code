import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';

export const MAX_OUTPUT = 16 * 1024 * 1024;
export class Bridge {
  private children = new Map<ChildProcessWithoutNullStreams, () => void>();
  private disposed = false;
  constructor(private launcher: string, private config: string, private timeout = 30000) {
    if (!path.isAbsolute(launcher) || !path.isAbsolute(config)) throw Error('Set absolute companion and TOML paths in user/machine settings on the extension host.');
  }
  dispose() { this.disposed = true; for (const cancel of this.children.values()) cancel(); this.children.clear(); }
  call(args: string[], input: object = {}, signal?: AbortSignal): Promise<any> {
    if (this.disposed || signal?.aborted) return Promise.reject(Error('Request cancelled'));
    return new Promise((resolve, reject) => {
      const child = spawn(this.launcher, [...args, '--config', this.config], {stdio: 'pipe', windowsHide: true, detached: process.platform !== 'win32'});
      const terminate = () => {
        if (!child.pid) return;
        const pid = child.pid;
        const signal = (sig: NodeJS.Signals) => { try { if (process.platform === 'win32') child.kill(sig); else process.kill(-pid, sig); } catch {} };
        signal('SIGTERM');
        const escalation = setTimeout(() => signal('SIGKILL'), 1000); escalation.unref();
      };
      this.children.set(child, () => finish(Error('Request cancelled')));
      let stdout: Buffer[] = [], stderr: Buffer[] = [], size = 0, done = false;
      const finish = (error?: Error, value?: unknown) => {
        if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); this.children.delete(child);
        if (error) { terminate(); reject(error); } else resolve(value);
      };
      const abort = () => finish(Error('Request cancelled'));
      const timer = setTimeout(() => finish(Error('Companion timed out. Check the configured installation and Git access.')), this.timeout);
      signal?.addEventListener('abort', abort, {once: true});
      const collect = (target: Buffer[]) => (chunk: Buffer) => { if (done) return; size += chunk.length; if (size > MAX_OUTPUT) finish(Error('Companion output exceeded the 16 MiB limit.')); else target.push(chunk); };
      child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr));
      child.stdin.on('error', () => {});
      child.on('error', e => finish(Error(`Cannot launch companion: ${e.message}. Check the absolute launcher path and its runtime.`)));
      child.on('close', code => {
        const err = Buffer.concat(stderr).toString('utf8').trim();
        if (code !== 0) { let message = err; try { message = JSON.parse(err).error || err; } catch {} finish(Error(`Companion failed: ${message || `exit ${code}`}. Check that the installation supports E01 review_roots.`)); return; }
        try { finish(undefined, JSON.parse(Buffer.concat(stdout).toString('utf8'))); } catch { finish(Error('Companion returned invalid JSON. Check installation compatibility.')); }
      });
      child.stdin.end(JSON.stringify(input));
    });
  }
}
export function relativeParts(value: unknown): string[] {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || path.posix.isAbsolute(value)) throw Error('Invalid repository-relative path');
  const parts = value.split('/'); if (parts.some(p => !p || p === '.' || p === '..')) throw Error('Invalid repository-relative path'); return parts;
}
export async function containedFile(root: string, relative: string): Promise<string> {
  if (!path.isAbsolute(root)) throw Error('Review root is not absolute');
  const parts = relativeParts(relative), realRoot = await fs.realpath(root);
  let cursor = realRoot;
  for (const part of parts) { cursor = path.join(cursor, part); const stat = await fs.lstat(cursor); if (stat.isSymbolicLink()) throw Error('Symbolic links are not opened as review files'); }
  const actual = await fs.realpath(cursor), rel = path.relative(realRoot, actual);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('File is outside the review root');
  return actual;
}
