import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PHONE_MAX_DIGITS, limitPhoneInput, phoneInputProps } from '../src/utils/phone.js';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('phone input accepts at most ten digits and ignores non-digits', () => {
  assert.equal(PHONE_MAX_DIGITS, 10);
  assert.equal(limitPhoneInput('0781234567'), '0781234567');
  assert.equal(limitPhoneInput('07812345678'), '0781234567');
  assert.equal(limitPhoneInput('+250 781 234 567'), '2507812345');
  assert.equal(limitPhoneInput('abc12x34'), '1234');
  assert.equal(limitPhoneInput(null), '');
  assert.equal(phoneInputProps.maxLength, 10);
  assert.equal(phoneInputProps.inputMode, 'numeric');
});

test('every phone entry field uses the shared ten-digit limit', () => {
  const files = [
    '../src/pages/AdminPages.jsx',
    '../src/pages/ProcurementCommitteePage.jsx',
    '../src/pages/SuppliersPage.jsx',
    '../src/components/portals/PortalProfile.jsx',
    '../src/components/portals/ProcurementDocumentView.jsx',
    '../src/components/portals/SettingsPage.jsx'
  ];
  for (const path of files) {
    const text = source(path);
    assert.match(text, /limitPhoneInput/, path);
    assert.match(text, /phoneInputProps/, path);
  }
  assert.doesNotMatch(source('../src/pages/ProcurementCommitteePage.jsx'), /maxLength=\{50\}/);
  assert.doesNotMatch(source('../src/components/portals/PortalProfile.jsx'), /maxLength=\{50\}/);
});
