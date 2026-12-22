/**
 * The one conformance test this module does not run. It saves the shared test
 * method for a new customer without a payer, then detaches it. PayPal saves an
 * account only while its owner approves a payment, and a vault token belongs to
 * the customer it was saved for. `saved-methods.test.ts` runs the same flow with
 * a payer approving: save, list, charge off-session, detach.
 */
const EXCLUDED =
  "direct payments (requires ANTELOPE_PAYMENT_TEST_METHOD) saves a method against a customer and lists it back";

beforeEach(function () {
  if (this.currentTest?.fullTitle() === EXCLUDED) this.skip();
});
