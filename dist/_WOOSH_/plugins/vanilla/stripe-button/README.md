# Stripe Button (`<stripe-button>`)

Self-contained zero-build Stripe Payment Link and optional `<stripe-buy-button>` Web Component enforcing HTTPS-only checkout URLs and rejecting leaked `sk_*` / `rk_*` secret keys.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/stripe-button/StripeButton.js"></script>
<stripe-button
  payment-link="https://buy.stripe.com/test_example"
  item-name="Pro License"
  amount="29.00"
  currency="USD"
></stripe-button>
```
