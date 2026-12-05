const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Home is marked current only on the flat workspace dashboard', async () => {
  const link = {attributes:{href:'/'}, dataset:{},
    getAttribute(name) { return this.attributes[name] || null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; }};
  const element = () => ({hidden:false, addEventListener() {}, setAttribute() {}, removeAttribute() {}});
  const elements = new Map([
    ['[data-sign-in]', element()], ['[data-sign-out]', element()], ['[data-account-email]', element()],
    ['[data-account-notice]', element()], ['[data-staff]', element()],
  ]);
  const document = {querySelector:selector => elements.get(selector),
    querySelectorAll:selector => selector === '.subnav a' ? [link] : []};
  const events = {};
  const window = {addEventListener(name, callback) { events[name] = callback; }};
  const context = {document, window, location:{pathname:'/', search:'', hash:'', port:'4173'},
    URL, URLSearchParams, fetch:async () => { throw new Error('offline fixture'); }};
  vm.runInNewContext(fs.readFileSync(require.resolve('./navigation.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.attributes['aria-current'], 'page');
  context.location.hash = '#round';
  events.hashchange();
  assert.equal(link.attributes['aria-current'], undefined);
});
