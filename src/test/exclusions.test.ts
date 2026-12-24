/**
 * PayPal saves an account only while its owner approves a payment, and gives no
 * time for it. `saved-methods.test.ts` covers the flow with a payer.
 */
const EXCLUDED =
  "direct payments (requires ANTELOPE_PAYMENT_TEST_METHOD) saves a method against a customer and lists it back";

beforeEach(function () {
  if (this.currentTest?.fullTitle() === EXCLUDED) this.skip();
});
