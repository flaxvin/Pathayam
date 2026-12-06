/**
 * The release this build is. Reported by /healthz and the Health screen.
 *
 * A constant rather than a read of package.json at start-up: the runtime image
 * need not carry package.json, and version.test.ts keeps the two in step.
 */
export const VERSION = "2.10.0";

/**
 * Where this version's release notes are, for the version line under Settings.
 * Every merge to main gets a GitHub release tagged v<VERSION>.
 */
export const RELEASE_URL = `https://github.com/flaxvin/Pathayam/releases/tag/v${VERSION}`;
