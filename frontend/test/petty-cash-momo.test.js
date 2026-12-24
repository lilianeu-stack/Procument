import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workspace = readFileSync(new URL('../src/components/portals/PaymentWorkspace.jsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');

test('Petty Cash MoMo form requires a type and only renders the selected identification input', () => {
  assert.ok(workspace.includes('MoMo identification type'));
  assert.ok(workspace.includes('<option value="PHONE_NUMBER">Phone Number</option>'));
  assert.ok(workspace.includes('<option value="MOMO_CODE">MoMo Code</option>'));
  assert.ok(workspace.includes("momoIdentificationType === 'PHONE_NUMBER' && <label"));
  assert.ok(workspace.includes("momoIdentificationType === 'MOMO_CODE' && <label"));
  assert.ok(workspace.includes('required value={momoIdentificationType}'));
});

test('changing MoMo selection clears previous values and submits only the active method details', () => {
  assert.ok(workspace.includes('setMomoIdentificationType(event.target.value);'));
  assert.ok(workspace.includes('setMomoIdentificationValue(\'\');'));
  assert.ok(workspace.includes('setMomoIdentificationType(\'\');'));
  assert.ok(workspace.includes("momoIdentificationType: pettyMethod === 'MoMo' ? momoIdentificationType : null"));
  assert.ok(workspace.includes("momoIdentificationValue: pettyMethod === 'MoMo' ? momoIdentificationValue : null"));
});

test('phone numbers are format-checked and saved identification appears in payment records', () => {
  assert.ok(workspace.includes('function validMomoPhoneNumber(value)'));
  assert.ok(workspace.includes('!validMomoPhoneNumber(momoIdentificationValue.trim())'));
  assert.ok(workspace.includes('Payment recorded as pending.'));
  assert.ok(workspace.includes('text-center text-xs font-semibold text-black'));
  assert.ok(workspace.includes('<ErrorState message={error} />'));
  assert.ok(workspace.includes('item.momoIdentificationValue'));
  assert.ok(workspace.includes('payment.momoIdentificationValue'));
});

test('emergency request form requires a payment method and requests details only for MoMo options', () => {
  assert.ok(workspace.includes('>Payment method\n'));
  assert.ok(workspace.includes('<option value="PHONE_NUMBER">Phone number</option>'));
  assert.ok(workspace.includes('<option value="IN_HAND">In hand</option>'));
  assert.ok(workspace.includes('<option value="MOMO_CODE">MoMo code</option>'));
  assert.ok(workspace.includes("emergencyForm.paymentMethodChoice === 'PHONE_NUMBER' && <label"));
  assert.ok(workspace.includes("emergencyForm.paymentMethodChoice === 'MOMO_CODE' && <label"));
  assert.ok(workspace.includes('paymentMethodChoice === \'IN_HAND\' ? \'In hand\' : \'MoMo\''));
  assert.ok(workspace.includes('momoIdentificationValue: paymentMethodChoice === \'IN_HAND\' ? null : paymentDetails'));
});
