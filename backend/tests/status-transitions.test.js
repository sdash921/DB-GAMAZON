const test = require("node:test");
const assert = require("node:assert/strict");
const { getAllowedNextStatuses, isAllowedStatusTransition } = require("../statusTransitions");

test("Created can move to transit, depot or cancelled", () => {
  assert.deepEqual(getAllowedNextStatuses("Created"), ["In Transit", "At Depot", "Cancelled"]);
});
test("Out for delivery can be delivered", () => {
  assert.equal(isAllowedStatusTransition("Out for delivery", "Delivered"), true);
});
test("Delivered and Cancelled are terminal", () => {
  assert.deepEqual(getAllowedNextStatuses("Delivered"), []);
  assert.deepEqual(getAllowedNextStatuses("Cancelled"), []);
  assert.equal(isAllowedStatusTransition("Cancelled", "Delivered"), false);
});
test("cannot skip directly from Created to Delivered", () => {
  assert.equal(isAllowedStatusTransition("Created", "Delivered"), false);
});
