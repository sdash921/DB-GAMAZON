const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateDeliveryPrice } = require('../pricing');

test('Standard uses base + distance + actual weight when dimensions absent', () => {
  const result = calculateDeliveryPrice({ distanceKm: 250, weightKg: 5, deliveryType: 'Standard' });
  assert.equal(result.total_cost, 7250);
  assert.equal(result.chargeable_weight_kg, 5);
});

test('Express applies 1.3 multiplier', () => {
  const result = calculateDeliveryPrice({ distanceKm: 250, weightKg: 5, deliveryType: 'Express' });
  assert.equal(result.total_cost, 9425);
});

test('volumetric weight is used when greater than actual weight', () => {
  const result = calculateDeliveryPrice({ distanceKm: 100, weightKg: 2, lengthCm: 100, widthCm: 50, heightCm: 40, deliveryType: 'Standard' });
  assert.equal(result.volumetric_weight_kg, 40);
  assert.equal(result.chargeable_weight_kg, 40);
  assert.equal(result.total_cost, 7000);
});

test('partial dimensions are rejected', () => {
  assert.throws(() => calculateDeliveryPrice({ distanceKm: 10, weightKg: 2, lengthCm: 10, deliveryType: 'Standard' }), /All three/);
});
