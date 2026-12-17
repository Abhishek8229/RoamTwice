// Playwright's isolated API server loads this module explicitly. Never load it in a deployed API.
import { installGoogleFixture } from './google-oauth-fixture.mjs';
installGoogleFixture();
