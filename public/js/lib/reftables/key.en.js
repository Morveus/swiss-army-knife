/* Keyboard codes, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   Three columns for one key, and they do not mean the same thing.
   `event.key` is what the key produces — it follows the layout and the
   modifiers. `event.code` is the physical key — it does not move with the
   layout, which is why WASD stays WASD on an AZERTY keyboard. `keyCode` is
   the deprecated numeric value: still emitted, never to be relied on. */

export default {
  "table": "key",
  "lang": "en",
  "groups": [
    {
      "id": "editing",
      "rows": [
        { "id": "k-backspace", "key": "Backspace", "code": "Backspace", "keycode": 8, "what": "Deletes backwards. Cancel it in a handler and the character stays." },
        { "id": "k-tab", "key": "Tab", "code": "Tab", "keycode": 9, "what": "Moves the focus. Trapping it breaks keyboard navigation: think twice." },
        { "id": "k-enter", "key": "Enter", "code": "Enter", "keycode": 13, "what": "Submits, or inserts a line break. `NumpadEnter` shares the same `key`." },
        { "id": "k-space", "key": " ", "code": "Space", "keycode": 32, "what": "The `key` really is a single space character, not the word « Space »." },
        { "id": "k-delete", "key": "Delete", "code": "Delete", "keycode": 46, "what": "Deletes forwards. On a Mac keyboard it needs the Fn key." },
        { "id": "k-insert", "key": "Insert", "code": "Insert", "keycode": 45, "what": "Toggles overwrite mode. Absent from most laptop keyboards." }
      ]
    },
    {
      "id": "navigation",
      "rows": [
        { "id": "k-escape", "key": "Escape", "code": "Escape", "keycode": 27, "what": "Closes a dialog or cancels. A native `<dialog>` already handles it." },
        { "id": "k-arrowup", "key": "ArrowUp", "code": "ArrowUp", "keycode": 38, "what": "Up. The old name `Up` only shows up on very old browsers." },
        { "id": "k-arrowdown", "key": "ArrowDown", "code": "ArrowDown", "keycode": 40, "what": "Down." },
        { "id": "k-arrowleft", "key": "ArrowLeft", "code": "ArrowLeft", "keycode": 37, "what": "Left." },
        { "id": "k-arrowright", "key": "ArrowRight", "code": "ArrowRight", "keycode": 39, "what": "Right." },
        { "id": "k-home", "key": "Home", "code": "Home", "keycode": 36, "what": "Start of the line, or top of the page." },
        { "id": "k-end", "key": "End", "code": "End", "keycode": 35, "what": "End of the line, or bottom of the page." },
        { "id": "k-pageup", "key": "PageUp", "code": "PageUp", "keycode": 33, "what": "One screen up." },
        { "id": "k-pagedown", "key": "PageDown", "code": "PageDown", "keycode": 34, "what": "One screen down." }
      ]
    },
    {
      "id": "modifiers",
      "rows": [
        { "id": "k-shift", "key": "Shift", "code": "ShiftLeft", "keycode": 16, "what": "`ShiftRight` for the other one. Read `event.shiftKey` rather than the key itself." },
        { "id": "k-control", "key": "Control", "code": "ControlLeft", "keycode": 17, "what": "`event.ctrlKey`. On macOS the shortcut modifier is Meta, not this one." },
        { "id": "k-alt", "key": "Alt", "code": "AltLeft", "keycode": 18, "what": "`event.altKey`. This is the Option key on a Mac." },
        { "id": "k-meta", "key": "Meta", "code": "MetaLeft", "keycode": 91, "what": "Command on macOS, Windows key elsewhere. `event.metaKey`." },
        { "id": "k-capslock", "key": "CapsLock", "code": "CapsLock", "keycode": 20, "what": "State readable with `getModifierState('CapsLock')`, the honest way to warn on a password field." },
        { "id": "k-contextmenu", "key": "ContextMenu", "code": "ContextMenu", "keycode": 93, "what": "Opens the context menu, like a right click." },
        { "id": "k-numlock", "key": "NumLock", "code": "NumLock", "keycode": 144, "what": "Switches the numeric keypad between digits and navigation." },
        { "id": "k-scrolllock", "key": "ScrollLock", "code": "ScrollLock", "keycode": 145, "what": "A relic. Almost nothing reads it any more." },
        { "id": "k-pause", "key": "Pause", "code": "Pause", "keycode": 19, "what": "Pause / Break. Rarely wired to anything." },
        { "id": "k-printscreen", "key": "PrintScreen", "code": "PrintScreen", "keycode": 44, "what": "Often intercepted by the system before the page ever sees it." }
      ]
    },
    {
      "id": "function",
      "rows": [
        { "id": "k-f1", "key": "F1", "code": "F1", "keycode": 112, "what": "Opens the browser help: a shortcut worth leaving alone." },
        { "id": "k-f2", "key": "F2", "code": "F2", "keycode": 113, "what": "Rename, by convention, in file managers and tables." },
        { "id": "k-f3", "key": "F3", "code": "F3", "keycode": 114, "what": "Find next in several browsers." },
        { "id": "k-f4", "key": "F4", "code": "F4", "keycode": 115, "what": "Alt+F4 closes the window on Windows: never bind it." },
        { "id": "k-f5", "key": "F5", "code": "F5", "keycode": 116, "what": "Reload. Ctrl+F5 forces a reload past the cache." },
        { "id": "k-f6", "key": "F6", "code": "F6", "keycode": 117, "what": "Moves the focus to the address bar." },
        { "id": "k-f7", "key": "F7", "code": "F7", "keycode": 118, "what": "Caret browsing in Firefox." },
        { "id": "k-f8", "key": "F8", "code": "F8", "keycode": 119, "what": "Step over, in most debuggers." },
        { "id": "k-f9", "key": "F9", "code": "F9", "keycode": 120, "what": "Toggles a breakpoint, in most debuggers." },
        { "id": "k-f10", "key": "F10", "code": "F10", "keycode": 121, "what": "Reaches the menu bar on Windows." },
        { "id": "k-f11", "key": "F11", "code": "F11", "keycode": 122, "what": "Full screen. The Fullscreen API is the reliable way to ask for it." },
        { "id": "k-f12", "key": "F12", "code": "F12", "keycode": 123, "what": "Opens the developer tools; the page cannot prevent it." }
      ]
    },
    {
      "id": "typing",
      "rows": [
        { "id": "k-keya", "key": "a", "code": "KeyA", "keycode": 65, "what": "`code` is `KeyA` wherever that key sits: on AZERTY it types « q »." },
        { "id": "k-keyz", "key": "z", "code": "KeyZ", "keycode": 90, "what": "The last letter of the `KeyA`…`KeyZ` range." },
        { "id": "k-digit0", "key": "0", "code": "Digit0", "keycode": 48, "what": "The top row of digits: `Digit0` to `Digit9`, 48 to 57." },
        { "id": "k-digit9", "key": "9", "code": "Digit9", "keycode": 57, "what": "On AZERTY these need Shift, but `code` does not change." },
        { "id": "k-numpad0", "key": "0", "code": "Numpad0", "keycode": 96, "what": "The numeric keypad: `Numpad0` to `Numpad9`, 96 to 105." },
        { "id": "k-numpadenter", "key": "Enter", "code": "NumpadEnter", "keycode": 13, "what": "Same `key` and same `keyCode` as Enter: only `code` tells them apart." },
        { "id": "k-semicolon", "key": ";", "code": "Semicolon", "keycode": 186, "what": "Above 185, the numbers depend on the layout: read `code` instead." },
        { "id": "k-equal", "key": "=", "code": "Equal", "keycode": 187, "what": "The key that carries `=` on a QWERTY keyboard." },
        { "id": "k-comma", "key": ",", "code": "Comma", "keycode": 188, "what": "The key that carries `,`." },
        { "id": "k-minus", "key": "-", "code": "Minus", "keycode": 189, "what": "The key that carries `-`." },
        { "id": "k-period", "key": ".", "code": "Period", "keycode": 190, "what": "The key that carries `.`." },
        { "id": "k-slash", "key": "/", "code": "Slash", "keycode": 191, "what": "The key that carries `/`: the search shortcut on many sites." },
        { "id": "k-backquote", "key": "`", "code": "Backquote", "keycode": 192, "what": "The backtick key, top left on QWERTY." },
        { "id": "k-bracketleft", "key": "[", "code": "BracketLeft", "keycode": 219, "what": "The key that carries `[`." },
        { "id": "k-backslash", "key": "\\", "code": "Backslash", "keycode": 220, "what": "The key that carries `\\`." },
        { "id": "k-bracketright", "key": "]", "code": "BracketRight", "keycode": 221, "what": "The key that carries `]`." },
        { "id": "k-quote", "key": "'", "code": "Quote", "keycode": 222, "what": "The key that carries the apostrophe." }
      ]
    }
  ]
};
