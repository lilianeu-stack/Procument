import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeCommitteeReviews } from '../src/utils/committeeReviews.js';

test('duplicate RFQ recommendations collapse to the newest review while distinct recommendations remain', () => {
  const reviews = [
    { id: 8, rfqId: 25, reference: 'RFQ-25', recommendation: { supplierId: 4, supplierName: 'Muringa' } },
    { id: 7, rfqId: 25, reference: 'RFQ-25', recommendation: { supplierId: 4, supplierName: 'Muringa' } },
    { id: 6, rfqId: 25, reference: 'RFQ-25', recommendation: { supplierId: 9, supplierName: 'Liliane' } }
  ];

  const result = dedupeCommitteeReviews(reviews);

  assert.deepEqual(result.map(({ id, recommendation }) => [id, recommendation.supplierName]), [
    [8, 'Muringa'],
    [6, 'Liliane']
  ]);
});

test('RFQs without a recommendation are also represented only once', () => {
  const reviews = [
    { id: 2, rfqId: 25, recommendation: null },
    { id: 3, rfqId: 25, recommendation: null }
  ];

  assert.deepEqual(dedupeCommitteeReviews(reviews).map(({ id }) => id), [3]);
});
