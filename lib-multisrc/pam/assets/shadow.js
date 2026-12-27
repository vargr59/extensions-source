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
            // The site fingerprints navigator.webdriver; Chromium's automation flag must read as a normal browser's
            const nav = win.Object.getOwnPropertyDescriptor(win.Navigator.prototype, 'webdriver');
            if (nav) win.Object.defineProperty(win.Navigator.prototype, 'webdriver', { ...nav, get: () => false });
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
            // An event from inside a closed root shows outside listeners no node of it, nor does a slot in one
            const hostOf = getter(rootProto, 'host');
            const getRootNode = win.Node.prototype.getRootNode;
            const closedAround = (node) => {
                const roots = [];
                for (let root = getRootNode.call(node); root.nodeType === 11 && hostOf.call(root); root = getRootNode.call(hostOf.call(root))) {
                    if (closed.has(hostOf.call(root))) roots.push(root);
                }
                return roots;
            };
            const realPath = win.Event.prototype.composedPath;
            const currentTarget = getter(win.Event.prototype, 'currentTarget');
            const { composedPath } = {
                composedPath() {
                    const path = realPath.call(this);
                    const current = currentTarget.call(this);
                    const inside = new Set(current?.nodeType ? closedAround(current) : []);
                    return path.filter((node) => !node.nodeType || closedAround(node).every((root) => inside.has(root)));
                },
            };
            replace(win.Event.prototype, 'composedPath', 'value', mask(composedPath, realPath));
            for (const slottable of [win.Element.prototype, win.Text.prototype]) {
                const getSlot = getter(slottable, 'assignedSlot');
                const assignedSlot = getter(
                    {
                        get assignedSlot() {
                            const slot = getSlot.call(this);
                            return slot && closedAround(slot).length ? null : slot;
                        },
                    },
                    'assignedSlot',
                );
                replace(slottable, 'assignedSlot', 'get', mask(assignedSlot, getSlot));
            }
            // A desktop Chromium without proprietary codecs, as this server's is, reads as a bot to the site: say what
            // Chrome and Android's WebView would
            const proprietary = /\b(avc[13]|mp4a|h264)\b/i;
            const playType = win.HTMLMediaElement.prototype.canPlayType;
            const { canPlayType } = {
                canPlayType(type) {
                    return proprietary.test(type) ? 'probably' : playType.call(this, type);
                },
            };
            replace(win.HTMLMediaElement.prototype, 'canPlayType', 'value', mask(canPlayType, playType));
            if (win.MediaSource) {
                const sourceType = win.MediaSource.isTypeSupported;
                const { isTypeSupported } = {
                    isTypeSupported(type) {
                        return proprietary.test(type) || sourceType.call(this, type);
                    },
                };
                replace(win.MediaSource, 'isTypeSupported', 'value', mask(isTypeSupported, sourceType));
            }
            for (const decoder of [win.VideoDecoder, win.AudioDecoder]) {
                if (!decoder) continue;
                const configSupported = decoder.isConfigSupported;
                const { isConfigSupported } = {
                    isConfigSupported(config) {
                        if (!proprietary.test(config?.codec)) return configSupported.call(this, config);
                        return win.Promise.resolve({ supported: true, config: { ...config } });
                    },
                };
                replace(decoder, 'isConfigSupported', 'value', mask(isConfigSupported, configSupported));
            }
            const capabilities = win.MediaCapabilities?.prototype.decodingInfo;
            if (capabilities) {
                const { decodingInfo } = {
                    decodingInfo(config) {
                        const codecs = `${config?.video?.contentType ?? ''} ${config?.audio?.contentType ?? ''}`;
                        if (!proprietary.test(codecs)) return capabilities.call(this, config);
                        return win.Promise.resolve({ supported: true, smooth: true, powerEfficient: true, configuration: config });
                    },
                };
                replace(win.MediaCapabilities.prototype, 'decodingInfo', 'value', mask(decodingInfo, capabilities));
            }
            // Canvas taint enforcement: KCEF doesn't taint canvases on cross-origin draws, so the site
            // detects that getImageData succeeds and refuses to render. Track cross-origin draws ourselves.
            const taintedCanvases = new WeakSet();
            const pageOrigin = win.location.origin;
            const realDrawImage = win.CanvasRenderingContext2D.prototype.drawImage;
            const { drawImage } = {
                drawImage(source) {
                    const src = source?.src;
                    if (typeof src === 'string' && src) {
                        try {
                            const u = new URL(src, win.location.href);
                            if (u.origin !== pageOrigin) {
                                taintedCanvases.add(this.canvas);
                                console.warn('Pam taint-mark: ' + u.origin);
                            }
                        } catch {}
                    }
                    return realDrawImage.apply(this, arguments);
                },
            };
            replace(win.CanvasRenderingContext2D.prototype, 'drawImage', 'value', mask(drawImage, realDrawImage));
            const taintError = (method, iface) => {
                const e = new win.DOMException(
                    `Failed to execute '${method}' on '${iface}': The canvas has been tainted by cross-origin data.`,
                    'SecurityError',
                );
                Object.defineProperty(e, 'code', { value: 18 });
                return e;
            };
            const realGetImageData = win.CanvasRenderingContext2D.prototype.getImageData;
            const { getImageData } = {
                getImageData() {
                    if (taintedCanvases.has(this.canvas)) {
                        console.warn('Pam taint-block: getImageData');
                        throw taintError('getImageData', 'CanvasRenderingContext2D');
                    }
                    return realGetImageData.apply(this, arguments);
                },
            };
            replace(win.CanvasRenderingContext2D.prototype, 'getImageData', 'value', mask(getImageData, realGetImageData));
            const realToDataURL = win.HTMLCanvasElement.prototype.toDataURL;
            const { toDataURL } = {
                toDataURL() {
                    if (taintedCanvases.has(this)) throw taintError('toDataURL', 'HTMLCanvasElement');
                    return realToDataURL.apply(this, arguments);
                },
            };
            replace(win.HTMLCanvasElement.prototype, 'toDataURL', 'value', mask(toDataURL, realToDataURL));
            const realToBlob = win.HTMLCanvasElement.prototype.toBlob;
            const { toBlob } = {
                toBlob() {
                    if (taintedCanvases.has(this)) throw taintError('toBlob', 'HTMLCanvasElement');
                    return realToBlob.apply(this, arguments);
                },
            };
            replace(win.HTMLCanvasElement.prototype, 'toBlob', 'value', mask(toBlob, realToBlob));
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
