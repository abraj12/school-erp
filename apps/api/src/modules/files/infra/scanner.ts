import { connect } from 'node:net';

export interface Scanner {
  /** Resolves with a verdict. Throws if no verdict could be obtained: callers must not treat that as clean. */
  scan(bytes: Buffer): Promise<'CLEAN' | 'INFECTED'>;
}

export const SCANNER = Symbol('Scanner');

export class UnconfiguredScanner implements Scanner {
  scan(): Promise<never> {
    return Promise.reject(new Error('No malware scanner is configured. Set CLAMAV_HOST.'));
  }
}

/** clamd INSTREAM protocol: length-prefixed chunks, terminated by a zero-length chunk. */
export class ClamAvScanner implements Scanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 30_000,
  ) {}

  scan(bytes: Buffer): Promise<'CLEAN' | 'INFECTED'> {
    return new Promise((resolve, reject) => {
      const socket = connect(this.port, this.host);
      let reply = '';
      socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error('clamd timed out')));
      socket.on('error', reject);
      socket.on('data', (d) => (reply += d.toString('utf8')));
      socket.on('close', () => {
        const text = reply.replace(/\0/g, '').trim();
        if (/^stream: OK$/.test(text)) resolve('CLEAN');
        else if (/^stream: .+ FOUND$/.test(text)) resolve('INFECTED');
        else reject(new Error(`Unexpected clamd reply: ${text || '(empty)'}`));
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let i = 0; i < bytes.length; i += 65_536) {
          const chunk = bytes.subarray(i, i + 65_536);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(chunk.length);
          socket.write(len);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
