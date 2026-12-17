import assert from "node:assert/strict";
import test from "node:test";
import { calculateDepositAmount } from "../src/services/payment/payment-request.service.js";

test("deposit is the policy percent of the amount owed, rounded up to 1.000 đ", () => {
  assert.equal(calculateDepositAmount(1134000, 30), 341000);
  assert.equal(calculateDepositAmount(2000000, 30), 600000);
  assert.equal(calculateDepositAmount(500, 30), 500);
  assert.equal(calculateDepositAmount(1000000, 0), 0);
  assert.equal(calculateDepositAmount(1000000, 150), 1000000);
});
