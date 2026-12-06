'use strict';

const loginForm = document.getElementById('workspace-login');
const loginButton = loginForm.querySelector('button');
const loginStatus = document.getElementById('login-status');
const localTabs = new Set(['/', '/index.html', '/setup', '/sessions', '/uploads', '/game-cost']);

function loginDestination() {
  const target = new URLSearchParams(location.search).get('next') || '/';
  try {
    const url = new URL(target, location.origin);
    if (url.origin === location.origin && localTabs.has(url.pathname)) return url.pathname + url.hash;
  } catch {}
  return '/';
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  loginButton.disabled = true;
  loginStatus.textContent = 'Signing in…';
  const credentials = Object.fromEntries(new FormData(loginForm));
  loginForm.elements.password.value = '';
  try {
    const response = await fetch('/api/uploads/login', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(credentials)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not sign in.');
    location.replace(loginDestination());
  } catch (error) {
    loginStatus.textContent = error.message;
    loginButton.disabled = false;
  }
});

fetch('/api/uploads/status').then(async response => {
  if (!response.ok) throw new Error('Could not check local sign-in.');
  const {email, hub} = await response.json();
  if (email) location.replace(loginDestination());
  else if (!hub) loginStatus.textContent = 'Configure the hub address before signing in.';
  else loginButton.disabled = false;
}).catch(error => {
  loginStatus.textContent = error.message;
  loginButton.disabled = false;
});
