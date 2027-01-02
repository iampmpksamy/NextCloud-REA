import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

const need = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name}: eval "$(sh tests/helpers/dovecot.sh start)"`);
  return value;
};

/** The real IMAP server that tests/helpers/dovecot.sh has started. */
export const dovecot = () => ({
  port: Number(need('TEST_IMAP_PORT')),
  startTlsPort: Number(need('TEST_IMAP_STARTTLS_PORT')),
  certificate: fs.readFileSync(need('TEST_IMAP_CERTIFICATE'), 'utf8'),
  key: fs.readFileSync(need('TEST_IMAP_CERTIFICATE').replace(/crt$/, 'key'), 'utf8'),
  password: 'imap-only'
});

/** Another mail program of the same person. Says one command after the other, and gives back the whole answers. */
export class ImapClient {
  private number = 0;
  private buffer = Buffer.alloc(0);
  private wake: () => void = () => undefined;
  private constructor(private readonly socket: tls.TLSSocket) {
    socket.on('data', (d: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, d]);
      this.wake();
    });
  }

  static async open(username: string): Promise<ImapClient> {
    const server = dovecot();
    const socket = tls.connect({ port: server.port, host: 'localhost', ca: server.certificate });
    await new Promise<void>((resolve, reject) => socket.once('secureConnect', resolve).once('error', reject));
    const client = new ImapClient(socket);
    await client.until(/^\* OK.*\r\n/);
    await client.say(`LOGIN "${username}" "${server.password}"`);
    return client;
  }

  private async until(pattern: RegExp): Promise<string> {
    const end = Date.now() + 10_000;
    for (;;) {
      const text = this.buffer.toString('latin1');
      const found = pattern.exec(text);
      if (found) {
        const length = found.index + found[0].length;
        this.buffer = this.buffer.subarray(length);
        return Buffer.from(text.slice(0, length), 'latin1').toString();
      }
      if (Date.now() > end) throw new Error(`No answer: ${text.slice(-300)}`);
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        setTimeout(resolve, 200);
      });
    }
  }

  async say(command: string): Promise<string> {
    const tag = `t${++this.number}`;
    this.socket.write(`${tag} ${command}\r\n`);
    const answer = await this.until(new RegExp(`(^|\\r\\n)${tag} (OK|NO|BAD).*\\r\\n`));
    if (!new RegExp(`(^|\\n)${tag} OK`).test(answer)) throw new Error(`${command}: ${answer}`);
    return answer;
  }

  async add(folder: string, mail: string | Buffer, flags = ''): Promise<void> {
    const bytes = Buffer.from(mail);
    const tag = `t${++this.number}`;
    this.socket.write(`${tag} APPEND "${folder}" (${flags}) {${bytes.length}}\r\n`);
    await this.until(/\+.*\r\n/);
    this.socket.write(Buffer.concat([bytes, Buffer.from('\r\n')]));
    const answer = await this.until(new RegExp(`(^|\\r\\n)${tag} (OK|NO|BAD).*\\r\\n`));
    if (!answer.includes(`${tag} OK`)) throw new Error(answer);
  }

  /** The whole mails of a folder, oldest first. */
  async all(folder: string): Promise<string[]> {
    const opened = await this.say(`EXAMINE "${folder}"`).catch((err: Error) => (err.message.includes('NONEXISTENT') ? '* 0 EXISTS' : Promise.reject(err)));
    if (/^\* 0 EXISTS/m.test(opened)) return [];
    const answer = await this.say('FETCH 1:* (FLAGS BODY.PEEK[])');
    return answer.split(/\* \d+ FETCH /).slice(1);
  }

  close(): void {
    this.socket.destroy();
  }
}

export interface Middle {
  port: number;
  /** Changes what the server says from now on */
  change: (text: string) => string;
  /** Says nothing more, or ends every connection */
  mute: boolean;
  cut(): void;
  /** Every command of a client */
  commands: string[];
  connections: number;
  close(): Promise<void>;
}

/** Stands between a client and the IMAP server, and makes of it a server with other abilities or bad days. */
export async function startMiddle(): Promise<Middle> {
  const real = dovecot();
  const open = new Set<net.Socket>();
  const middle: Middle = {
    port: 0,
    change: (text) => text,
    mute: false,
    cut: () => open.forEach((s) => s.destroy()),
    commands: [],
    connections: 0,
    close: () =>
      new Promise((resolve) => {
        middle.cut();
        server.close(() => resolve());
      })
  };
  const server = tls.createServer({ key: real.key, cert: real.certificate }, (client) => {
    middle.connections++;
    const upstream = tls.connect({ port: real.port, host: 'localhost', ca: real.certificate });
    for (const s of [client, upstream]) {
      open.add(s);
      s.on('error', () => undefined);
      s.on('close', () => {
        open.delete(s);
        client.destroy();
        upstream.destroy();
      });
    }
    client.on('data', (d: Buffer) => {
      middle.commands.push(...d.toString('latin1').split('\r\n').filter(Boolean));
      upstream.write(d);
    });
    upstream.on('data', (d: Buffer) => {
      if (!middle.mute) client.write(Buffer.from(middle.change(d.toString('latin1')), 'latin1'));
    });
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  middle.port = (server.address() as net.AddressInfo).port;
  return middle;
}
