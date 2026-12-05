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
    const localHash = location.pathname === '/' ? location.hash : '';
    const current = location.pathname === '/uploads' ? '/sessions' : location.pathname.startsWith('/uploads/') ? '/uploads' :
      location.pathname === '/' ? ({'#setup':'/setup','#agentsview':'/agentsview','#round':'/capture',
        '#sessions':'/sessions','#investment':'/investment'}[localHash] || '/setup') : location.pathname;
    for (const group of document.querySelectorAll('.nav-group')) group.removeAttribute('data-current');
    for (const link of document.querySelectorAll('.subnav a')) {
      if (link.getAttribute('href') === current || link.getAttribute('href') === '/#' +
          ({'/setup':'setup','/agentsview':'agentsview','/capture':'round','/sessions':'sessions','/investment':'investment'}[current] || '')) {
        link.setAttribute('aria-current', 'page');
        link.closest('.nav-group')?.setAttribute('data-current', 'true');
      } else link.removeAttribute('aria-current');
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
    if (!account.hub) return;
    for (const link of document.querySelectorAll('[data-hub-path]')) {
      const url = new URL(link.dataset.hubPath, account.hub);
      url.hash = 'workspace-port=' + location.port;
      link.href = url.href;
      link.hidden = link.hasAttribute('data-staff') && !account.staff;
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
