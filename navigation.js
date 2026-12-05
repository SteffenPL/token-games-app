(() => {
  const one = selector => document.querySelector(selector);
  const signIn = one('[data-sign-in]');
  const signOut = one('[data-sign-out]');
  const identity = one('[data-account-email]');
  let account;
  let requestNumber = 0;

  function returnPath() {
    return location.pathname === '/login' ? '/' : location.pathname + location.search + location.hash;
  }
  function locationChanged() {
    signIn.href = '/login?' + new URLSearchParams({next: returnPath()});
    const atHome = ['/', '/index.html'].includes(location.pathname) && !location.hash;
    for (const link of document.querySelectorAll('.subnav a')) {
      if (atHome && link.getAttribute('href') === '/') link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  async function refresh() {
    const current = ++requestNumber;
    const response = await fetch('/api/uploads/status');
    if (!response.ok) throw new Error();
    const next = await response.json();
    if (current !== requestNumber) return;
    account = next;
    identity.textContent = account.email || '';
    identity.hidden = signOut.hidden = !account.email;
    signIn.hidden = !!account.email || location.pathname === '/login';
    one('[data-staff]').hidden = !account.staff;
    for (const item of document.querySelectorAll('[data-signed-out]')) item.hidden = !!account.email;
    for (const item of document.querySelectorAll('[data-cloud]')) item.hidden = !account.email;
    if (!account.hub) return;
    for (const link of document.querySelectorAll('[data-hub-path]')) {
      const url = new URL(link.dataset.hubPath, account.hub);
      if (!['/game', '/feedback'].includes(link.dataset.hubPath)) url.hash = 'workspace-port=' + location.port;
      link.href = url.href;
      link.hidden = (link.hasAttribute('data-staff') && !account.staff) ||
        (link.hasAttribute('data-cloud') && !account.email);
    }
  }
  function sync() { refresh().catch(() => {}); }
  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    try {
      const response = await fetch('/api/uploads/logout', {method: 'POST',
        headers: {'Content-Type':'application/json', 'X-Workspace-Session':account?.session || ''}, body:'{}'});
      if (!response.ok) {
        await refresh();
        if (account?.email) throw new Error();
      }
      location.reload();
    } catch {
      one('[data-account-notice]').textContent = 'Could not sign out. Try again.';
      signOut.disabled = false;
    }
  });
  locationChanged();
  sync();
  window.addEventListener('hashchange', locationChanged);
  window.addEventListener('focus', sync);
  window.addEventListener('pageshow', sync);
  window.addEventListener('workspace-account-change', sync);
})();
