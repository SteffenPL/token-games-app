const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('the current navigation group is marked without opening its menu on page load', async () => {
  const group = {attributes:{}, dataset:{}, setAttribute(name, value) {
    this.attributes[name] = value;
    if (name === 'data-current') this.dataset.current = value;
  }, removeAttribute(name) { delete this.attributes[name]; if (name === 'data-current') delete this.dataset.current; }};
  const link = {attributes:{href:'/setup'}, dataset:{}, closest:() => group,
    getAttribute(name) { return this.attributes[name] || null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; }};
  const element = () => ({hidden:false, addEventListener() {}, setAttribute() {}, removeAttribute() {}});
  const elements = new Map([
    ['[data-sign-in]', element()], ['[data-sign-out]', element()], ['[data-account-email]', element()],
    ['[data-account-notice]', element()], ['[data-staff]', element()],
  ]);
  const document = {querySelector:selector => elements.get(selector),
    querySelectorAll:selector => selector === '.subnav a' ? [link] : selector === '.nav-group' ? [group] : []};
  const window = {addEventListener() {}};
  const context = {document, window, location:{pathname:'/setup', search:'', hash:'', port:'4173'},
    URL, URLSearchParams, fetch:async () => { throw new Error('offline fixture'); }};
  vm.runInNewContext(fs.readFileSync(require.resolve('./navigation.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(link.attributes['aria-current'], 'page');
  assert.equal(group.dataset.current, 'true');
  assert.equal(group.attributes.open, undefined);
});
