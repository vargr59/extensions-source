// Runs in the page's own world before its scripts. The site draws its reader in a closed shadow root, which reads from
// another world can't enter: every root is attached open, while the page's own world still sees its closed ones as closed.
(() => {
    const attach = Element.prototype.attachShadow;
    const getRoot = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get;
    const native = Function.prototype.toString;
    const closed = new WeakSet();
    const { attachShadow } = {
        attachShadow(init) {
            if (init?.mode === 'closed') closed.add(this);
            return attach.call(this, { ...init, mode: 'open' });
        },
    };
    const shadowRoot = Object.getOwnPropertyDescriptor(
        {
            get shadowRoot() {
                return closed.has(this) ? null : getRoot.call(this);
            },
        },
        'shadowRoot',
    ).get;
    const originals = new Map([
        [attachShadow, attach],
        [shadowRoot, getRoot],
    ]);
    const { toString } = {
        toString() {
            return native.call(originals.get(this) ?? this);
        },
    };
    originals.set(toString, native);
    const replace = (target, name, field, value) =>
        Object.defineProperty(target, name, { ...Object.getOwnPropertyDescriptor(target, name), [field]: value });
    replace(Element.prototype, 'attachShadow', 'value', attachShadow);
    replace(Element.prototype, 'shadowRoot', 'get', shadowRoot);
    replace(Function.prototype, 'toString', 'value', toString);
})();
