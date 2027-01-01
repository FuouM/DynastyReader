// The page's side of the host. It answers to the names the Tauri packages call, so the
// frontend is the same code on both backends.
(() => {
  if (window.__TAURI_INTERNALS__ || window.top !== window) return;
  const post = __DR_POST__;
  const windows = __DR_HTTP_ASSETS__;
  const waiting = new Map();
  const callbacks = new Map();
  const listeners = new Map();
  // Starts past the ids of any page before this one, so a late answer to that page finds nothing.
  let lastId = Date.now() * 1000;

  const base64 = (bytes) => {
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };

  const asBytes = (v) => {
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    return null;
  };

  const send = (cmd, args, options) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve, reject });
      const bytes = asBytes(args);
      // A command with raw bytes carries its arguments in headers instead.
      const json = JSON.stringify((bytes ? options && options.headers : args) || {});
      post(`${id}\n${cmd}\n${bytes ? base64(bytes) : ""}\n${json}`);
    });

  const invoke = (cmd, args, options) => {
    if (cmd === "plugin:event|listen") {
      const id = ++lastId;
      if (!listeners.has(args.event)) listeners.set(args.event, new Map());
      listeners.get(args.event).set(id, args.handler);
      return Promise.resolve(id);
    }
    if (cmd === "plugin:event|unlisten") {
      listeners.get(args.event)?.delete(args.eventId);
      return Promise.resolve(null);
    }
    return send(cmd, args, options);
  };

  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {
      invoke,
      transformCallback(callback, once = false) {
        const id = ++lastId;
        callbacks.set(id, (data) => {
          if (once) callbacks.delete(id);
          return callback && callback(data);
        });
        return id;
      },
      unregisterCallback: (id) => callbacks.delete(id),
      runCallback: (id, data) => callbacks.get(id)?.(data),
      callbacks,
      convertFileSrc: (path, protocol = "asset") =>
        windows ? `http://${protocol}.localhost/${encodeURIComponent(path)}` : `${protocol}://localhost/${encodeURIComponent(path)}`,
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      plugins: {},
    },
  });
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => listeners.get(event)?.delete(id),
  };

  Object.defineProperty(window, "__dr", {
    value: {
      done(id, ok, value) {
        const w = waiting.get(id);
        waiting.delete(id);
        if (w) ok ? w.resolve(value) : w.reject(value);
      },
      // The answer is raw bytes, kept by the host for one fetch.
      bytes(id, key) {
        const w = waiting.get(id);
        waiting.delete(id);
        if (w) fetch(`/__dr/${key}`).then((r) => r.arrayBuffer()).then(w.resolve, w.reject);
      },
      emit(event, payload) {
        for (const [id, handler] of listeners.get(event) ?? []) {
          try {
            callbacks.get(handler)?.({ event, id, payload });
          } catch (err) {
            console.error(err);
          }
        }
      },
    },
  });
})();
