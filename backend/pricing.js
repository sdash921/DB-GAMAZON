const DEFAULT_TARIFF = Object.freeze({
    basePrice: 500,
    pricePerKm: 25,
    pricePerKg: 100,
    expressMultiplier: 1.3,
    volumetricDivisor: 5000
});

// Dimensions are centimeters. Chargeable weight is max(actual, volumetric).
function calculateDeliveryPrice({ distanceKm, weightKg, lengthCm, widthCm, heightCm, deliveryType }, tariff = DEFAULT_TARIFF) {
    const distance = Number(distanceKm);
    const actualWeight = Number(weightKg);
    if (!Number.isFinite(distance) || distance <= 0) throw new Error('Route distance must be greater than zero');
    if (!Number.isFinite(actualWeight) || actualWeight <= 0) throw new Error('Parcel weight must be greater than zero');
    if (!['Standard', 'Express'].includes(deliveryType)) throw new Error('Unsupported delivery type');

    const dimensions = [lengthCm, widthCm, heightCm];
    const hasAny = dimensions.some(v => v !== null && v !== undefined && v !== '');
    const hasAll = dimensions.every(v => v !== null && v !== undefined && v !== '');
    if (hasAny && !hasAll) throw new Error('All three parcel dimensions are required when volumetric weight is used');

    let volumetricWeight = 0;
    if (hasAll) {
        const [l, w, h] = dimensions.map(Number);
        if ([l, w, h].some(v => !Number.isFinite(v) || v <= 0)) throw new Error('Parcel dimensions must be greater than zero');
        volumetricWeight = (l * w * h) / tariff.volumetricDivisor;
    }
    const chargeableWeight = Math.max(actualWeight, volumetricWeight);
    const subtotal = tariff.basePrice + distance * tariff.pricePerKm + chargeableWeight * tariff.pricePerKg;
    const multiplier = deliveryType === 'Express' ? tariff.expressMultiplier : 1;
    const total = Math.round((subtotal * multiplier + Number.EPSILON) * 100) / 100;
    return {
        currency: 'KZT', base_price: tariff.basePrice, distance_km: distance,
        distance_charge: Math.round(distance * tariff.pricePerKm * 100) / 100,
        actual_weight_kg: actualWeight,
        volumetric_weight_kg: Math.round(volumetricWeight * 10000) / 10000,
        chargeable_weight_kg: Math.round(chargeableWeight * 10000) / 10000,
        weight_charge: Math.round(chargeableWeight * tariff.pricePerKg * 100) / 100,
        delivery_type: deliveryType, multiplier, total_cost: total
    };
}
module.exports = { DEFAULT_TARIFF, calculateDeliveryPrice };
