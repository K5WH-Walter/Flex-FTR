'use strict';
/*
 * electron-builder afterPack hook (macOS only).
 *
 * Without an Apple Developer certificate electron-builder skips signing, and
 * changing Info.plist (we add NSLocalNetworkUsageDescription) breaks the
 * signature Electron ships with. macOS then won't grant Local Network access
 * (the radio is unreachable, even by IP) and Gatekeeper reports the app as
 * "damaged". Re-sign the whole bundle ad hoc so the signature is valid, then
 * verify it and the Local Network description before the DMG is made.
 */
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'darwin') return;
  const app = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

  const plist = path.join(app, 'Contents', 'Info.plist');
  const desc = execFileSync('plutil', ['-extract', 'NSLocalNetworkUsageDescription', 'raw', '-o', '-', plist]).toString().trim();
  if (!desc) throw new Error('NSLocalNetworkUsageDescription is missing from Info.plist');
  console.log(`  • Local Network description: ${desc}`);

  run('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app]);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  console.log(`  • ad-hoc signed ${path.basename(app)}`);
};
