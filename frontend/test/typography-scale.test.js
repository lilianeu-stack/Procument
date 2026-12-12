import { test } from 'node:test';
import assert from 'node:assert/strict';
import postcss from 'postcss';
import { scaleFontSizes } from '../postcss-font-scale.js';

test('font-size scale adjusts utility and responsive values without changing layout declarations', async () => {
  const result = await postcss([scaleFontSizes()]).process(
    '.small { font-size: 12px; line-height: 16px; } @media (min-width: 640px) { .heading { font-size: clamp(28px, 2rem, 36px); margin: 4px; } }',
    { from: undefined }
  );

  assert.equal(
    result.css,
    '.small { font-size: 13.8px; line-height: 16px; } @media (min-width: 640px) { .heading { font-size: clamp(32.2px, 2.3rem, 41.4px); margin: 4px; } }'
  );
});
