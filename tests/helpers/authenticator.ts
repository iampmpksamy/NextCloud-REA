import crypto from 'node:crypto';

/** A passkey in software. Answers like a phone with a fingerprint sensor, or badly on request. */
export class Authenticator {
  private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly id = crypto.randomBytes(32);
  counter = 0;

  constructor(
    private readonly origin: string,
    private readonly rpId = new URL(origin).hostname
  ) {}

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  private authData(flags: number, extra: Buffer = Buffer.alloc(0)): Buffer {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    return Buffer.concat([crypto.createHash('sha256').update(this.rpId).digest(), Buffer.from([flags]), count, extra]);
  }

  register(challenge: string, options: { origin?: string } = {}) {
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    // COSE key: { 1: 2, 3: -7, -1: 1, -2: x, -3: y }
    const cose = Buffer.concat([
      Buffer.from('a5010203262001215820', 'hex'),
      Buffer.from(jwk.x!, 'base64url'),
      Buffer.from('225820', 'hex'),
      Buffer.from(jwk.y!, 'base64url')
    ]);
    const data = this.authData(0x45, Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]));
    const attestation = Buffer.concat([
      Buffer.from('a363666d74646e6f6e656761747453746d74a0686175746844617461', 'hex'),
      Buffer.from([0x58, data.length]),
      data
    ]);
    const id = this.id.toString('base64url');
    return {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: this.clientData('webauthn.create', challenge, options.origin ?? this.origin).toString('base64url'),
        attestationObject: attestation.toString('base64url'),
        transports: ['internal']
      }
    };
  }

  /** `verified: false`: somebody touched it, but gave no fingerprint and no PIN. */
  sign(challenge: string, options: { origin?: string; verified?: boolean } = {}) {
    const client = this.clientData('webauthn.get', challenge, options.origin ?? this.origin);
    const data = this.authData(options.verified === false ? 0x01 : 0x05);
    const signature = crypto.sign('sha256', Buffer.concat([data, crypto.createHash('sha256').update(client).digest()]), this.keys.privateKey);
    const id = this.id.toString('base64url');
    return {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: client.toString('base64url'),
        authenticatorData: data.toString('base64url'),
        signature: signature.toString('base64url')
      }
    };
  }
}
