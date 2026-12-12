import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const styles = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

test('global line color covers shared tokens and explicit component borders', () => {
  assert.match(styles, /--pims-border-subtle:\s*#C8E6C9/);
  assert.match(styles, /--pims-border:\s*#C8E6C9/);
  assert.match(styles, /--pims-border-strong:\s*#C8E6C9/);
  assert.match(styles, /--pims-interaction-border:\s*#C8E6C9/);
  assert.match(styles, /--pims-document-rule:\s*#C8E6C9/);
  const loginStyles = readFileSync(new URL('../src/pages/LoginPage.css', import.meta.url), 'utf8');
  assert.match(loginStyles, /--pims-border:\s*rgb\(0 0 0 \/ 0\.12\)/);
  assert.match(loginStyles, /--pims-interaction-border:\s*rgb\(124 179 66 \/ 0\.55\)/);
  assert.match(styles, /\*:not\(\.login-shell\):not\(\.login-shell \*\),\s*\*:not\(\.login-shell\):not\(\.login-shell \*\)::before,\s*\*:not\(\.login-shell\):not\(\.login-shell \*\)::after\s*\{\s*border-color:\s*#C8E6C9 !important;\s*\}\s*$/);
});
