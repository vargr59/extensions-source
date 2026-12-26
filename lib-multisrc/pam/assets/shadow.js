// Runs in the page's own world before its scripts. The site draws its reader in a closed shadow root, which reads from
// another world can't enter: every root is attached open, while the page still sees its closed ones as closed. Frames
// get the same as soon as the page reaches into them, so their untouched copies of these functions can't be used.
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
    const patch = (win) => {
        if (!win || patched.has(win)) return;
        patched.add(win);
        try {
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
            for (const frame of [win.HTMLIFrameElement, win.HTMLFrameElement]) {
                for (const name of ['contentWindow', 'contentDocument']) {
                    const get = getter(frame.prototype, name);
                    const reach = getter(
                        {
                            get [name]() {
                                const value = get.call(this);
                                patch(name === 'contentWindow' ? value : value?.defaultView);
                                return value;
                            },
                        },
                        name,
                    );
                    replace(frame.prototype, name, 'get', mask(reach, get));
                }
            }
        } catch {
            // Another site's frame: the page can't reach into it either
        }
    };
    patch(window);
})();
