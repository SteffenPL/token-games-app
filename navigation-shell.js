const fs = require('node:fs/promises');
const path = require('node:path');

function attribute(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function renderLocalPage(document, hub) {
  const source = await fs.readFile(path.join(__dirname, 'menu.html'), 'utf8');
  const hubLink = route => hub ? 'href="' + attribute(new URL(route, hub).href) + '"' : 'aria-disabled="true"';
  const menu = source.replace(/href="([^"]+)"(?: data-local-href="([^"]+)")?/g,
    (_, remote, local) => local ? 'href="' + local + '"' :
      hubLink(remote) + ' data-hub-path="' + remote + '"');
  const header = `<a class="skip" href="#main">Skip to content</a>
<header class="mast"><div class="brand">Token Games <span class="place">On this laptop</span></div>
<div class="mast-account"><a class="bridge" data-hub-path="/setup" ${hubLink('/setup')}>Online hub</a>
<span data-account-email hidden></span><a data-sign-in href="/login">Sign in</a>
<button data-sign-out hidden>Sign out</button><span role="status" data-account-notice></span></div></header>
<nav class="subnav" aria-label="Token Games pages">${menu}
<a data-staff data-hub-path="/admin/" ${hubLink('/admin/')} hidden>Administration <span class="nav-star" aria-label="sign-in required">*</span></a>
</nav><div class="auth-note">* Sign-in required</div>`;
  return document.toString().replace('<!--local-navigation-->', () => header);
}
module.exports = {renderLocalPage};
