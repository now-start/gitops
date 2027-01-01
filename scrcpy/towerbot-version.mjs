export const PACKAGE = 'com.nowstart.towerbot';
export const MIN_VERSION = '1.6.32';
export const MIN_CODE = 71;
export const MAX_CODE = 2_100_000_000;
export const MAX_APK_BYTES = 256 * 1024 * 1024;

export function isVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9})){2}$/.test(value);
}

export function isSha256(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

// Callers validate both versions at their input boundary, including legacy installs.
export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function supportsVersion(version) {
  return isVersion(version) && compareVersions(version, MIN_VERSION) >= 0;
}

export function supportsUpdate({ version, code }) {
  return Number.isInteger(code) && code >= MIN_CODE && supportsVersion(version);
}

// Checked APK identity only. Device, transfer size and history have separate checks.
export function sameApp(a, b) {
  return a.version === b.version && a.code === b.code && a.sha256 === b.sha256;
}

export function sameRelease(a, b) {
  return sameApp(a, b) && a.size === b.size;
}
