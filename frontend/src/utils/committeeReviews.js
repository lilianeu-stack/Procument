export function dedupeCommitteeReviews(reviews) {
  const grouped = new Map();

  for (const review of reviews) {
    const rfqKey = review.rfqId ?? review.reference ?? review.id;
    const recommendation = review.recommendation;
    const supplierId = Number(recommendation?.supplierId);
    const supplierKey = recommendation?.supplierId != null && Number.isFinite(supplierId)
      ? `supplier:${supplierId}`
      : recommendation?.supplierName
        ? `supplier-name:${recommendation.supplierName.trim().toLowerCase()}`
        : 'no-recommendation';
    const key = JSON.stringify([String(rfqKey), supplierKey]);
    const existing = grouped.get(key);
    const currentId = Number(review.id);
    const existingId = Number(existing?.id);

    if (!existing || (Number.isFinite(currentId) && (!Number.isFinite(existingId) || currentId > existingId))) {
      grouped.set(key, review);
    }
  }

  return [...grouped.values()].sort((left, right) => Number(right.id) - Number(left.id));
}
