export const FIXTURE_CLIENT_ID: string;
export const FIXTURE_CLIENT_SECRET: string;
export function googleCallback(
  authorizationUrl: string,
  identity: { email: string; name: string },
): URL;
export function installGoogleFixture(): () => void;
