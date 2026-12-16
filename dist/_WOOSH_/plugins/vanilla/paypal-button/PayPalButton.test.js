import test from "node:test";
import assert from "node:assert/strict";

import {
  PayPalButton,
  normalizeCurrency,
  normalizeAmount,
  formatPayPalAmount,
  parsePresetAmounts,
  sanitizePayPalUrl,
  sanitizePayPalMeHandle,
  buildPayPalCheckout,
} from "./PayPalButton.js";

test("PayPal helpers normalize currency, amounts, and preset lists", () => {
  assert.equal(typeof PayPalButton, "function");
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
