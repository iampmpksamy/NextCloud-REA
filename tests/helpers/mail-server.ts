import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

export interface Mail {
  to: string;
  text: string;
  /** Everybody it goes to, as said on the envelope */
  recipients: string[];
  /** As it arrived */
  raw: string;
}
export interface MailServer {
  port: number;
  certificate: string;
  mails: Mail[];
  logins: string[];
  /** Everything that arrived without encryption. */
  plain: string[];
  close(): Promise<void>;
}

/** A small mail server on localhost with its own certificate, which this process trusts from then on. */
export async function startMailServer(
  options: { startTls?: boolean; offerStartTls?: boolean; trusted?: boolean; password?: string; refuses?: string; /** Ends the connection after a mail has arrived, without a word */ vanishes?: boolean } = {}
): Promise<MailServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-mail-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-addext', 'basicConstraints=critical,CA:FALSE', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const secure = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });
  if (options.trusted !== false) tls.setDefaultCACertificates([...tls.getCACertificates('default'), secure.cert.toString()]);

  const mails: Mail[] = [];
  const logins: string[] = [];
  const plain: string[] = [];
  const sockets = new Set<net.Socket>();

  const talk = (socket: net.Socket, encrypted: boolean, greet = true) => {
    let buffer = '';
    let to = '';
    let recipients: string[] = [];
    let inData = false;
    const say = (text: string) => socket.write(`${text}\r\n`);
    const onData = (chunk: Buffer) => {
      if (!encrypted) plain.push(chunk.toString());
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          const body = line.slice(line.indexOf('\r\n\r\n') + 4);
          const quoted = /quoted-printable/i.test(line);
          const text = quoted
            ? body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
            : body;
          mails.push({ to, recipients, raw: line, text: `${/^Subject: .*(?:\r\n[ \t].*)*/m.exec(line)?.[0] ?? ''}\n${text}` });
          recipients = [];
          if (options.vanishes) return void socket.destroy();
          say('250 stored');
        } else if (/^EHLO/i.test(line)) {
          socket.write(`250-localhost\r\n${encrypted ? '250-AUTH PLAIN\r\n' : options.offerStartTls === false ? '' : '250-STARTTLS\r\n'}250 8BITMIME\r\n`);
        } else if (/^STARTTLS/i.test(line) && options.offerStartTls === false) {
          say('502 no');
        } else if (/^STARTTLS/i.test(line)) {
          say('220 go');
          socket.off('data', onData);
          const safe = new tls.TLSSocket(socket, { isServer: true, secureContext: tls.createSecureContext(secure) });
          safe.on('error', () => undefined);
          talk(safe, true, false);
          return;
        } else if (/^AUTH PLAIN/i.test(line)) {
          const [, user, password] = Buffer.from(line.split(' ')[2]!, 'base64').toString().split('\0');
          logins.push(`${user}:${password}`);
          say(options.password !== undefined && options.password !== password ? '535 no' : '235 yes');
        } else if (/^RCPT TO:/i.test(line)) {
          to = /<(.*?)>/.exec(line)![1]!;
          if (to === options.refuses) say('550 5.1.1 No such person here');
          else {
            recipients.push(to);
            say('250 ok');
          }
        } else if (/^DATA/i.test(line)) {
          inData = true;
          say('354 go');
        } else if (/^QUIT/i.test(line)) {
          say('221 bye');
          socket.end();
        } else {
          say('250 ok');
        }
      }
    };
    socket.on('data', onData);
    socket.on('error', () => undefined);
    if (greet) say('220 localhost ready');
  };

  const server = options.startTls
    ? net.createServer((socket) => talk(socket, false))
    : tls.createServer(secure, (socket) => talk(socket, true));
  server.on('connection', (s: net.Socket) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    certificate: secure.cert.toString(),
    mails,
    logins,
    plain,
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      })
  };
}
