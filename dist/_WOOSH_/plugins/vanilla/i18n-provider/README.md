# I18n Provider (`<i18n-provider>`)

Standards-based `Intl` Web Component and `I18nEngine` class for declarative multi-language websites with zero external dependencies.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/i18n-provider/I18nProvider.js"></script>
<i18n-provider auto-detect controls>
  <script type="application/json" data-locale="en">{ "greeting": "Hello" }</script>
  <script type="application/json" data-locale="it">{ "greeting": "Ciao" }</script>
</i18n-provider>
<h1 data-i18n="greeting">Hello</h1>
```
