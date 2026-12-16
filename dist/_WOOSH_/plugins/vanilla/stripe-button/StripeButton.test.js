import test from "node:test";
import assert from "node:assert/strict";

import {
  StripeButton,
  normalizeStripeCurrency,
  formatStripePrice,
  sanitizeStripePaymentUrl,
  validateStripePublishableKey,
  validateStripeBuyButtonId,
  buildStripeCheckout,
} from "./StripeButton.js";

test("Stripe key validator blocks secret/restricted keys and validates buy-button IDs", () => {
  assert.equal(typeof StripeButton, "function");

  const secretAttempt = validateStripePublishableKey("sk_live_51AbcDefGhIjKlMnOpQrSt");
  assert.equal(secretAttempt.valid, false);
  assert.equal(secretAttempt.isSecretKey, true);

  const restrictedAttempt = validateStripePublishableKey("rk_test_51AbcDefGhIjKlMnOpQrSt");
  assert.equal(restrictedAttempt.valid, false);
  assert.equal(restrictedAttempt.isSecretKey, true);

  const pubKey = validateStripePublishableKey("pk_test_51AbcDefGhIjKlMnOpQrSt");
  assert.equal(pubKey.valid, true);
  assert.equal(pubKey.key, "pk_test_51AbcDefGhIjKlMnOpQrSt");

  assert.equal(validateStripeBuyButtonId("buy_btn_1AbCdEf123"), "buy_btn_1AbCdEf123");
  assert.equal(validateStripeBuyButtonId("bad_id"), null);
});

test("Stripe Payment Link and Buy Button builders sanitize URLs and forward optional checkout params", () => {
  assert.equal(normalizeStripeCurrency("gbp"), "GBP");
  assert.equal(formatStripePrice("29", "USD", "month").endsWith("/mo"), true);
  assert.equal(sanitizeStripePaymentUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeStripePaymentUrl("http://buy.stripe.com/test_123"), null);

  const paymentLink = buildStripeCheckout({
    paymentLink: "https://buy.stripe.com/test_a1b2c3",
    prefilledEmail: "reader@example.com",
    clientReferenceId: "order-42",
    promoCode: "WOOSH20",
    locale: "en",
  });
  assert.equal(paymentLink.valid, true);
  assert.equal(paymentLink.mode, "payment-link");
  assert.ok(paymentLink.url.includes("prefilled_email=reader%40example.com"));
  assert.ok(paymentLink.url.includes("client_reference_id=order-42"));
  assert.ok(paymentLink.url.includes("prefilled_promo_code=WOOSH20"));

  const embed = buildStripeCheckout({
    buyButtonId: "buy_btn_1AbCdEf123",
    publishableKey: "pk_test_51AbcDefGhIjKlMnOpQrSt",
    paymentLink: "https://buy.stripe.com/test_fallback",
  });
  assert.equal(embed.valid, true);
  assert.equal(embed.mode, "buy-button");
  assert.equal(embed.buyButtonId, "buy_btn_1AbCdEf123");

  const leakedSecret = buildStripeCheckout({
    buyButtonId: "buy_btn_1AbCdEf123",
    publishableKey: "sk_live_51AbcDefGhIjKlMnOpQrSt",
  });
  assert.equal(leakedSecret.valid, false);
});
