// The hub remembers only the port, so the return trip works after a port collision.
fetch('/api/uploads/status').then(response => response.json()).then(({hub}) => {
  if (!hub) return;
  for (const link of document.querySelectorAll('[data-hub-path]')) {
    const url = new URL(link.dataset.hubPath, hub);
    url.hash = 'workspace-port=' + location.port;
    link.href = url.href;
    link.hidden = false;
  }
}).catch(() => {});
