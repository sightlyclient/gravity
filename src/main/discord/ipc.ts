/**
 * Minimal client for the local Discord desktop app's IPC socket: an 8-byte header (opcode, length; both
 * little-endian int32) followed by JSON. Only what Rich Presence needs. No dependency, no network: the
 * socket is a named pipe on Windows and a Unix socket elsewhere.
 */
import { EventEmitter } from 'node:events';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { DiscordActivity } from '@shared/presence';

export const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 } as const;

export function encodeFrame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

export class FrameDecoder {
  private buf = Buffer.alloc(0);

  push(chunk: Buffer): { op: number; data: unknown }[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: { op: number; data: unknown }[] = [];
    while (this.buf.length >= 8) {
      const length = this.buf.readInt32LE(4);
      if (length < 0 || length > 1 << 20) throw new Error('Bad frame from Discord');
      if (this.buf.length < 8 + length) break;
      out.push({ op: this.buf.readInt32LE(0), data: JSON.parse(this.buf.subarray(8, 8 + length).toString('utf8')) });
      this.buf = this.buf.subarray(8 + length);
    }
    return out;
  }
}

/** Where Discord may be listening: ten numbered pipes, plus the Flatpak and Snap sandboxes on Linux. */
export function socketPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.GRAVITY_DISCORD_IPC) return [env.GRAVITY_DISCORD_IPC];
  const numbers = Array.from({ length: 10 }, (_, i) => i);
  if (platform === 'win32') return numbers.map((i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const bases = [...new Set([env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, '/tmp'].filter((d): d is string => !!d))];
  const subs = ['', 'app/com.discordapp.Discord', 'app/com.discordapp.DiscordCanary', 'snap.discord', 'snap.discord-canary'];
  return bases.flatMap((base) => subs.flatMap((sub) => numbers.map((i) => join(base, sub, `discord-ipc-${i}`))));
}

interface Reply { cmd?: string; evt?: string | null; nonce?: string; data?: { code?: number; message?: string; user?: { username?: string; global_name?: string | null } } }

export interface PresenceClient {
  connect(clientId: string): Promise<{ user: string | null }>;
  setActivity(activity: DiscordActivity | null): Promise<void>;
  close(): void;
  on(event: 'disconnect', listener: () => void): unknown;
}

const TIMEOUT_MS = 5000;
const OPEN_TIMEOUT_MS = 2000;

/** Discord answered an update with an error. The connection itself is still good. */
export class DiscordRefused extends Error {}

export class DiscordIpc extends EventEmitter implements PresenceClient {
  private socket: Socket | null = null;
  private nonce = 0;
  private closed = false;
  private waiting = new Map<string, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();

  constructor(private readonly paths: () => string[] = () => socketPaths(), private readonly pid: number = process.pid) {
    super();
  }

  /** Tries each place Discord may listen until one completes the handshake. */
  async connect(clientId: string): Promise<{ user: string | null }> {
    this.close();
    this.closed = false;
    let failure = new Error('Discord isn’t running on this computer.');
    for (const path of this.paths()) {
      const socket = await open(path);
      if (this.closed) { socket?.destroy(); break; }
      if (!socket) continue;
      try {
        return await this.handshake(socket, clientId);
      } catch (err) {
        failure = err as Error;
        this.release();
        // A rejected application ID is the same answer on every pipe.
        if (this.closed || /client.?id/i.test(failure.message)) break;
      }
    }
    throw failure;
  }

  private async handshake(socket: Socket, clientId: string): Promise<{ user: string | null }> {
    this.socket = socket;
    const decoder = new FrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      try {
        for (const f of decoder.push(chunk)) this.onFrame(socket, f.op, f.data as Reply);
      } catch {
        socket.destroy();
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => this.drop(socket));
    const ready = await this.request('ready', OP.HANDSHAKE, { v: 1, client_id: clientId });
    const user = ready.data?.user;
    return { user: user?.global_name || user?.username || null };
  }

  async setActivity(activity: DiscordActivity | null): Promise<void> {
    const nonce = String(++this.nonce);
    // Leaving `activity` out clears the presence.
    await this.request(nonce, OP.FRAME, { cmd: 'SET_ACTIVITY', args: { pid: this.pid, ...(activity ? { activity } : {}) }, nonce });
  }

  close(): void {
    this.closed = true;
    this.release();
  }

  private release(): void {
    const s = this.socket;
    this.socket = null;
    s?.destroy();
    this.failAll('Discord connection closed');
  }

  private request(key: string, op: number, payload: unknown): Promise<Reply> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('Not connected to Discord'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(key); reject(new Error('Discord did not answer')); socket.destroy(); }, TIMEOUT_MS);
      this.waiting.set(key, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      socket.write(encodeFrame(op, payload));
    });
  }

  private onFrame(socket: Socket, op: number, data: Reply): void {
    if (op === OP.PING) { socket.write(encodeFrame(OP.PONG, data)); return; }
    if (op === OP.CLOSE) {
      // Sent for a bad application ID, among other things; the payload says why.
      const message = (data as { message?: string }).message ?? 'Discord closed the connection';
      this.failAll(message);
      socket.destroy();
      return;
    }
    const key = data.cmd === 'DISPATCH' && data.evt === 'READY' ? 'ready' : data.nonce ?? '';
    const w = this.waiting.get(key);
    if (!w) return;
    this.waiting.delete(key);
    if (data.evt === 'ERROR') w.reject(key === 'ready' ? new Error(data.data?.message ?? 'Discord refused the connection') : new DiscordRefused(data.data?.message ?? 'unknown reason'));
    else w.resolve(data);
  }

  private drop(socket: Socket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.failAll('Discord connection closed');
    this.emit('disconnect');
  }

  private failAll(message: string): void {
    const all = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of all) w.reject(new Error(message));
  }
}

function open(path: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const s = connect(path);
    const fail = () => { clearTimeout(timer); s.destroy(); resolve(null); };
    const timer = setTimeout(fail, OPEN_TIMEOUT_MS);
    s.once('error', fail);
    s.once('connect', () => { clearTimeout(timer); s.off('error', fail); resolve(s); });
  });
}
