# Flash Message Adapter (`woosh-flash-msg-adapter`)

WOOSH-aware event adapter that connects the Core Engine's `woosh:flash` notification bus to the standalone vanilla `<flash-msg>` Web Component without introducing any engine dependency inside `plugins/vanilla/flash-msg/`.

## Lifecycle & Events

- **Listens**: `woosh:flash` (string or `{ message, type }` detail payload)
- **Dispatches**: `flash-msg` on `document` with `{ detail: { message, type } }`
- **Depends On**: `vanilla-flash-msg` (`<flash-msg>`)

## Usage

Automatically loaded when active in the plugin registry, or imported directly:

```js
import "/_WOOSH_/plugins/woosh/flash-msg-adapter/FlashMsgAdapter.js";
import { emitWooshEvent, WOOSH_EVENTS } from "/_WOOSH_/engine/WooshBaseEngine.js";

emitWooshEvent(WOOSH_EVENTS.FLASH, { message: "Saved cleanly", type: "success" });
```
