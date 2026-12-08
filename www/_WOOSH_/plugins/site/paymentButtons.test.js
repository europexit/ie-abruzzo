import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeCurrency,
  normalizeAmount,
  formatPayPalAmount,
  parsePresetAmounts,
  sanitizePayPalUrl,
  sanitizePayPalMeHandle,
  buildPayPalCheckout,
} from "./PayPalButton.js";

import {
  normalizeStripeCurrency,
  formatStripePrice,
  sanitizeStripePaymentUrl,
  validateStripePublishableKey,
  validateStripeBuyButtonId,
  buildStripeCheckout,
} from "./StripeButton.js";

test("PayPal helpers normalize currency, amounts, and preset lists", () => {
  assert.equal(normalizeCurrency("eur"), "EUR");
  assert.equal(normalizeCurrency("invalid"), "USD");

  assert.equal(normalizeAmount("19.5"), "19.50");
  assert.equal(normalizeAmount("500", "JPY"), "500");
  assert.equal(normalizeAmount("-5"), null);
  assert.equal(normalizeAmount("0"), null);
  assert.equal(normalizeAmount("abc"), null);

  assert.deepEqual(parsePresetAmounts("5, 15.5, 5, invalid, 30", "USD"), ["5.00", "15.50", "30.00"]);
  assert.match(formatPayPalAmount("25", "USD"), /25[.,]00/);
  assert.ok(formatPayPalAmount("25", "USD", "en-US").includes("25.00"));
  assert.ok(formatPayPalAmount("25", "USD", "it-IT").includes("25,00"));
});

test("PayPal URL & PayPal.Me builders enforce HTTPS and safe handles", () => {
  assert.equal(sanitizePayPalUrl("javascript:alert(1)"), null);
  assert.equal(sanitizePayPalUrl("http://www.paypal.com/donate"), null);
  assert.equal(sanitizePayPalUrl("https://evil.example/phish", { allowedHosts: new Set(["www.paypal.com"]) }), null);
  assert.equal(
    sanitizePayPalUrl("https://www.paypal.com/ncp/payment/ABC123", { allowedHosts: new Set(["www.paypal.com"]) }),
    "https://www.paypal.com/ncp/payment/ABC123"
  );

  assert.equal(sanitizePayPalMeHandle("@wooshcms"), "wooshcms");
  assert.equal(sanitizePayPalMeHandle("../bad/path"), null);

  const ppMe = buildPayPalCheckout({
    mode: "donate",
    paypalMe: "wooshcms",
    amount: "15",
    currency: "EUR",
  });
  assert.equal(ppMe.valid, true);
  assert.equal(ppMe.url, "https://www.paypal.com/paypalme/wooshcms/15.00EUR");
});

test("PayPal webscr & hosted-button builders handle buy, donate, and subscribe modes", () => {
  const hosted = buildPayPalCheckout({
    mode: "donate",
    hostedButtonId: "HOSTED12345",
    amount: "10",
    currency: "USD",
  });
  assert.equal(hosted.valid, true);
  assert.ok(hosted.url.startsWith("https://www.paypal.com/donate/"));
  assert.ok(hosted.url.includes("hosted_button_id=HOSTED12345"));

  const sub = buildPayPalCheckout({
    mode: "subscribe",
    business: "billing@example.com",
    itemName: "Pro Support",
    amount: "12.00",
    currency: "USD",
    period: "M",
    frequency: "1",
    sandbox: true,
  });
  assert.equal(sub.valid, true);
  assert.ok(sub.url.startsWith("https://www.sandbox.paypal.com/cgi-bin/webscr"));
  assert.ok(sub.url.includes("cmd=_xclick-subscriptions"));
  assert.ok(sub.url.includes("a3=12.00"));
  assert.ok(sub.url.includes("t3=M"));

  const invalidSub = buildPayPalCheckout({
    mode: "subscribe",
    business: "billing@example.com",
  });
  assert.equal(invalidSub.valid, false);
});

test("Stripe key validator blocks secret/restricted keys and validates buy-button IDs", () => {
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
