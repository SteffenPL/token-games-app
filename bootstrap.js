'use strict';
const {checkStatus, installCLI} = require('./status');
const {scanText, installScanner, canInstall} = require('./upload-scan');

async function bootstrap() {
  let state = await checkStatus();
  if (!state.cliOK && ['install', 'update'].includes(state.action)) {
    console.log('Installing AgentsView…');
    await installCLI();
    state = await checkStatus();
  }
  if (!state.cliOK) throw new Error(state.cliMessage);
  try { await scanText('Token Games setup check'); }
  catch {
    try {
      if (!canInstall || process.env.BETTERLEAKS_BIN) throw new Error();
      console.log('Installing Betterleaks for upload scanning…');
      await installScanner();
    } catch { console.warn('Betterleaks is unavailable. You can retry installation when reviewing an upload.'); }
  }
}
bootstrap().catch(error => { console.error(error.message); process.exitCode = 1; });
