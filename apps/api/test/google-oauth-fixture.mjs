import { generateKeyPairSync, sign } from 'node:crypto';

export const FIXTURE_CLIENT_ID = 'roamtwice-google-fixture';
export const FIXTURE_CLIENT_SECRET = 'oauth-test-fixture-not-a-secret';
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The test-only browser callback; do not contact Google or use a real account. */
export function googleCallback(authorizationUrl, { email, name }) {
  const url = new URL(authorizationUrl);
  if (url.origin !== 'https://accounts.google.com' || !url.searchParams.get('code_challenge'))
    throw new Error('Expected a Google authorization URL with PKCE');
  const callback = new URL(url.searchParams.get('redirect_uri') ?? '');
  if (
    callback.pathname !== '/api/auth/callback/google' ||
    !['localhost', '127.0.0.1'].includes(callback.hostname)
  )
    throw new Error('Test callbacks require a loopback RoamTwice instance');
  callback.searchParams.set('state', url.searchParams.get('state') ?? '');
  callback.searchParams.set('code', base64({ email, name, nonce: url.searchParams.get('nonce') }));
  return callback;
}

/** Intercept Google's token and JWKS endpoints only in the test process. */
export function installGoogleFixture() {
  const originalFetch = globalThis.fetch;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'roamtwice-oauth-test-key';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const issuer = 'https://accounts.google.com';
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const endpoint = url.origin + url.pathname;
    if (endpoint === 'https://www.googleapis.com/oauth2/v3/certs')
      return Response.json({ keys: [jwk] });
    if (endpoint !== 'https://oauth2.googleapis.com/token') return originalFetch(input, init);
    const request = new Request(input, init);
    const form = new URLSearchParams(await request.text());
    const code = form.get('code');
    // Authorization-code exchange must include the verifier, and must not use real credentials.
    if (
      !code ||
      !form.get('code_verifier') ||
      form.get('client_id') !== FIXTURE_CLIENT_ID ||
      form.get('client_secret') !== FIXTURE_CLIENT_SECRET
    )
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const identity = JSON.parse(Buffer.from(code, 'base64url').toString('utf8'));
    const iat = Math.floor(Date.now() / 1000);
    const header = base64({ alg: 'RS256', kid, typ: 'JWT' });
    const claims = base64({
      iss: issuer,
      aud: FIXTURE_CLIENT_ID,
      sub: identity.email,
      iat,
      exp: iat + 600,
      email: identity.email,
      email_verified: true,
      name: identity.name,
      ...(identity.nonce ? { nonce: identity.nonce } : {}),
    });
    const signed = header + '.' + claims;
    return Response.json({
      access_token: 'fixture-oauth-access-token',
      token_type: 'Bearer',
      expires_in: 600,
      scope: 'openid profile email',
      id_token:
        signed + '.' + sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url'),
    });
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}
