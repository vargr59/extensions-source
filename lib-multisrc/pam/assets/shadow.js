// Runs in the page's own world before its scripts. The site draws its reader in a closed shadow root, which reads from
// another world can't enter: every root is attached open, while the page still sees its closed ones as closed. Frames
// get the same as soon as they are in the page, so their untouched copies of these functions can't be used.
(() => {
    // A frame of the page's own site is patched by the page once it reaches into it, sharing what it closed
    try {
        if (window !== top && top.document) return;
    } catch {
        // A frame of another site: patches only itself
    }
    const originals = new WeakMap();
    const closed = new WeakSet();
    const patched = new WeakSet();
    const mask = (fake, real) => {
        originals.set(fake, real);
        return fake;
    };
    const getter = (object, name) => Object.getOwnPropertyDescriptor(object, name).get;
    const replace = (target, name, field, value) =>
        Object.defineProperty(target, name, { ...Object.getOwnPropertyDescriptor(target, name), [field]: value });
    const frameWindow = getter(HTMLIFrameElement.prototype, 'contentWindow');
    const getterSetter = (name, real, after) =>
        Object.getOwnPropertyDescriptor(
            {
                set [name](value) {
                    real.call(this, value);
                    after.call(this);
                },
            },
            name,
        ).set;
    const patch = (win) => {
        if (!win || patched.has(win)) return;
        patched.add(win);
        try {
            // Android's WebView has no WebGPU; a desktop Chromium can offer it with no adapter behind it, and the
            // site's reader then fails to draw instead of drawing another way
            delete win.Navigator.prototype.gpu;
            const proto = win.Element.prototype;
            const attach = proto.attachShadow;
            const getRoot = getter(proto, 'shadowRoot');
            const { attachShadow } = {
                attachShadow(init) {
                    if (init?.mode === 'closed') closed.add(this);
                    return attach.call(this, { ...init, mode: 'open' });
                },
            };
            replace(proto, 'attachShadow', 'value', mask(attachShadow, attach));
            const shadowRoot = getter(
                {
                    get shadowRoot() {
                        return closed.has(this) ? null : getRoot.call(this);
                    },
                },
                'shadowRoot',
            );
            replace(proto, 'shadowRoot', 'get', mask(shadowRoot, getRoot));
            const rootProto = win.ShadowRoot.prototype;
            const getMode = getter(rootProto, 'mode');
            const mode = getter(
                {
                    get mode() {
                        return closed.has(this.host) ? 'closed' : getMode.call(this);
                    },
                },
                'mode',
            );
            replace(rootProto, 'mode', 'get', mask(mode, getMode));
            const native = win.Function.prototype.toString;
            const { toString } = {
                toString() {
                    return native.call(originals.get(this) ?? this);
                },
            };
            replace(win.Function.prototype, 'toString', 'value', mask(toString, native));
            // The site reaches its frames through window[i] too, which no getter stands behind: every frame is patched
            // as it lands in a document, by whatever put it there
            const reachFrames = function () {
                const root = (this?.startContainer ?? this)?.getRootNode?.();
                for (const frame of root?.querySelectorAll?.('iframe') ?? []) patch(frameWindow.call(frame));
            };
            const wrap = (target, name, field) => {
                const descriptor = Object.getOwnPropertyDescriptor(target, name);
                const real = descriptor?.[field];
                if (!real) return;
                const fake =
                    field === 'set'
                        ? getterSetter(name, real, reachFrames)
                        : {
                              [name](...args) {
                                  const value = real.apply(this, args);
                                  reachFrames.call(this);
                                  return value;
                              },
                          }[name];
                Object.defineProperty(fake, 'length', { value: real.length });
                replace(target, name, field, mask(fake, real));
            };
            for (const name of ['appendChild', 'insertBefore', 'replaceChild']) wrap(win.Node.prototype, name, 'value');
            for (const name of ['append', 'prepend', 'after', 'before', 'replaceWith', 'insertAdjacentElement', 'insertAdjacentHTML', 'setHTMLUnsafe']) {
                wrap(win.Element.prototype, name, 'value');
            }
            for (const name of ['innerHTML', 'outerHTML']) wrap(win.Element.prototype, name, 'set');
            for (const name of ['after', 'before', 'replaceWith']) wrap(win.CharacterData.prototype, name, 'value');
            for (const name of ['append', 'prepend', 'write', 'writeln']) wrap(win.Document.prototype, name, 'value');
            wrap(win.ShadowRoot.prototype, 'innerHTML', 'set');
            wrap(win.ShadowRoot.prototype, 'setHTMLUnsafe', 'value');
            wrap(win.Range.prototype, 'insertNode', 'value');
            for (const frame of [win.HTMLIFrameElement, win.HTMLFrameElement]) {
                const get = getter(frame.prototype, 'contentWindow');
                replace(
                    frame.prototype,
                    'contentWindow',
                    'get',
                    mask(
                        getter(
                            {
                                get contentWindow() {
                                    const value = get.call(this);
                                    patch(value);
                                    return value;
                                },
                            },
                            'contentWindow',
                        ),
                        get,
                    ),
                );
            }
        } catch {
            // Another site's frame: the page can't reach into it either
        }
    };
    patch(window);
})();
