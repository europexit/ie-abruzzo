# Flash Message (`<flash-msg>`)

Zero-build vanilla notification banner that displays one-time `sessionStorage` (`flashmsg`) messages on load and reacts to `flash-msg` DOM `CustomEvent` broadcasts or `.show(message)`.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/flash-msg/FlashMsg.js"></script>
<flash-msg></flash-msg>
```

For WOOSH `woosh:flash` event forwarding during authoring, enable `woosh-flash-msg-adapter`.
