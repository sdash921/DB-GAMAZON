const test = require("node:test");
const assert = require("node:assert/strict");
const { authSchemas } = require("../middleware/validate");

test("rejects malformed email", () => {
  assert.equal(authSchemas.login.safeParse({ email: "not-an-email", password: "Password123" }).success, false);
});
test("rejects short password", () => {
  assert.equal(authSchemas.login.safeParse({ email: "a@example.com", password: "123" }).success, false);
});
test("normalizes email", () => {
  const result = authSchemas.login.safeParse({ email: " USER@Example.com ", password: "Password123" });
  assert.equal(result.success, true);
  assert.equal(result.data.email, "user@example.com");
});
test("rejects role escalation during registration", () => {
  assert.equal(authSchemas.register.safeParse({ first_name: "A", last_name: "B", phone: "+77000000000", email: "a@example.com", password: "Password123", role: "Admin" }).success, false);
});
