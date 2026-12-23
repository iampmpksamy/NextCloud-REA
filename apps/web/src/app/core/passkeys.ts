import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { DainasCloudClient } from '@dainas/cloud-sdk';
import type { PasskeySignIn } from '@dainas/shared-types';

/** Asks the browser for a passkey: fingerprint, face or PIN. */
export async function answerWithPasskey(client: DainasCloudClient): Promise<PasskeySignIn> {
  const { ticket, options } = await client.askForPasskey();
  return { ticket, answer: await startAuthentication({ optionsJSON: options as Parameters<typeof startAuthentication>[0]['optionsJSON'] }) };
}

export async function addPasskey(client: DainasCloudClient, name: string): Promise<void> {
  const { ticket, options } = await client.startPasskey();
  const answer = await startRegistration({ optionsJSON: options as Parameters<typeof startRegistration>[0]['optionsJSON'] });
  await client.addPasskey({ ticket, name, answer });
}
