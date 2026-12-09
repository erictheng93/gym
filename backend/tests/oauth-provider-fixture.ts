import { vi } from 'vitest';
import { createHash } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

export const key = await generateKeyPair('RS256');
export const jwk = { ...await exportJWK(key.publicKey), kid: 'test' };
export const digest = (input: string) => createHash('sha256').update(input).digest('base64url');
export const mockProvider = (userId: string, email = 'x@x.test', verified = true) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).includes('certs') || String(input).includes('/auth/keys')) return Response.json({ keys: [jwk] });
    const params = new URLSearchParams(String(init?.body));
    const verifier = params.get('code_verifier')!;
    const idToken = await new SignJWT({ nonce: digest('oauth-nonce:' + verifier), email, email_verified: verified })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' }).setSubject(userId)
      .setIssuer('https://accounts.google.com').setAudience('test-client')
      .setIssuedAt().setExpirationTime('5m').sign(key.privateKey);
    return Response.json({ access_token: 'provider-private-token', refresh_token: 'provider-private-refresh', id_token: idToken });
  });
