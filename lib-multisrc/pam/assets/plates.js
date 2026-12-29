// Where the reader's page plates are on screen and which ones it has drawn.
(settleMs) => {
    // The reader sits in a shadow root: its plates are the children of the element holding the most pages
    let host = null;
    let root = null;
    let section = null;
    let most = 0;
    const hosts = [...document.body.getElementsByTagName('*')].filter((el) => el.shadowRoot);
    for (const candidate of hosts) {
        for (const el of candidate.shadowRoot.querySelectorAll('*')) {
            const pages = [...el.children].filter((child) => child.matches('canvas, img') || child.querySelector('canvas, img')).length;
            if (pages > most) {
                [host, root, section, most] = [candidate, candidate.shadowRoot, el, pages];
            }
        }
    }
    const article = document.querySelector('main article');
    host ??= article;
    root ??= host?.shadowRoot;
    // Temporary: what the reader holds on the live site, in lines short enough for the server's log
    const state = `article=${Boolean(article)} root=${Boolean(article?.shadowRoot)} hosts=${hosts.map((el) => el.tagName).join(',')} plates=${most}`;
    if (state !== window.pamReaderState) {
        window.pamReaderState = state;
        const tall = [...(document.querySelector('main') ?? document.body).getElementsByTagName('*')]
            .filter((el) => el.offsetHeight > 3000)
            .slice(-4)
            .map((el) => `${el.tagName}.${el.className}:${el.offsetHeight}:${el.childElementCount}`)
            .join(' ');
        const markup = (root?.innerHTML ?? '').replace(/<(\w+)[^>]*>/g, '<$1>').slice(0, 2000);
        const lines = [`${state} tall=${tall}`, ...(markup.match(/[^]{1,250}/g) ?? [])];
        lines.forEach((line, i) => console.warn(`Pam reader ${i}: ${line}`));
    }
    // The reader draws its plates once the site's scripts have its page list
    if (host && !section) return null;
    // No reader: the site's own check before reading, or, once the page has settled, a chapter it keeps for accounts
    if (!section) {
        const gate = { scale: devicePixelRatio, height: innerHeight, clear: [], plates: [] };
        if (document.getElementById('captcha-container')) return { ...gate, gate: 'check' };
        const settled = performance.now() - performance.getEntriesByType('navigation')[0].loadEventEnd > settleMs;
        if (!settled || !document.querySelector('main')) return null;
        // Temporary: the page around where the reader should be, when giving up on it
        const sketch = (el, depth) => {
            const name = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.split(' ')[0]}` : ''}${el.shadowRoot ? '#root' : ''}:${el.offsetHeight}`;
            const inside = el.children.length && depth < 5 ? [...el.children].map((child) => sketch(child, depth + 1)).join('') : el.textContent.trim().slice(0, 24);
            return `<${name}>${inside}</>`;
        };
        const reader = [...document.querySelector('main').getElementsByTagName('section')].find((el) => el.offsetHeight > 3000) ?? document.querySelector('main');
        (sketch(reader, 0).slice(0, 3000).match(/[^]{1,250}/g) ?? []).forEach((line, i) => console.warn(`Pam locked ${i}: ${line}`));
        return { ...gate, gate: 'locked' };
    }
    // Screen rows where nothing (an ad, a toolbar) covers the reader: the boxes of whatever sits on top of it
    const box = section.getBoundingClientRect();
    const xs = [0.02, 0.2, 0.35, 0.5, 0.65, 0.8, 0.98].map((f) => box.left + box.width * f);
    const covered = [];
    for (let y = Math.max(0, box.top); y < Math.min(innerHeight, box.bottom); y += 8) {
        for (const x of xs) {
            // From the document, a point over the reader only reaches the shadow root's host
            let cover = document.elementFromPoint(x, y);
            if (cover === host) cover = root.elementFromPoint(x, y);
            if (!cover || section.contains(cover)) continue;
            // The covering element's own box, and at least the sampled row
            const rect = cover.getBoundingClientRect();
            covered.push([Math.min(rect.top, y - 8) - 1, Math.max(rect.bottom, y + 8) + 1]);
        }
    }
    // Fixed or sticky layers above the page too: ads and toolbars that a tap would pass through
    const visible = (el) => {
        for (let node = el; node && node !== document.body; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.05) return false;
        }
        return true;
    };
    let dismiss = null;
    for (const el of document.body.getElementsByTagName('*')) {
        const style = getComputedStyle(el);
        if (style.position !== 'fixed' && style.position !== 'sticky') continue;
        if (!(Number(style.zIndex) > 0) || el.contains(host)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.right <= box.left || rect.left >= box.right) continue;
        if (rect.bottom <= 0 || rect.top >= innerHeight || !visible(el)) continue;
        // A layer that only frames its children (a toolbar's full-width wrapper) covers where they are
        const parts = style.pointerEvents === 'none' ? [...el.children].map((child) => child.getBoundingClientRect()) : [rect];
        for (const part of parts) if (part.height >= 1 && part.width >= 1) covered.push([part.top - 1, part.bottom + 1]);
        // An ad: a floating box around an iframe, closed by its own button
        const close = el.querySelector('iframe') && el.querySelector('button');
        if (close && !dismiss) {
            const at = close.getBoundingClientRect();
            const x = at.left + at.width / 2;
            const y = at.top + at.height / 2;
            if (close.contains(document.elementFromPoint(x, y))) dismiss = { x, y, clear: true };
        }
    }
    // Temporary: the page's errors, its graphics, and its last requests once a plate failed to load
    if (!window.pamErrorsLogged) {
        window.pamErrorsLogged = true;
        addEventListener('error', (event) => console.warn(`Pam page error: ${event.message} ${event.filename}:${event.lineno}`));
        addEventListener('unhandledrejection', (event) => console.warn(`Pam page rejection: ${event.reason}`));
    }
    if (!window.pamFailLogged && [...section.children].some((plate) => plate.querySelector('button'))) {
        window.pamFailLogged = true;
        (async () => {
            console.warn(`Pam fp: webdriver=${navigator.webdriver} dm=${navigator.deviceMemory} hc=${navigator.hardwareConcurrency} tp=${navigator.maxTouchPoints} vis=${document.visibilityState}`);
            // The site loads a cross-origin test image and checks canvas taint: if getImageData works (no taint), it won't render
            try {
                const img = new Image();
                img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
                await new Promise((r) => { img.onload = r; img.onerror = r; });
                const c = document.createElement('canvas');
                c.width = 1; c.height = 1;
                const ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0);
                let tainted = false;
                try { ctx.getImageData(0, 0, 1, 1); } catch { tainted = true; }
                console.warn(`Pam taint: sameOrigin=${!tainted}`);
            } catch (e) { console.warn(`Pam taint: error=${e.message}`); }
            const webgl = Boolean(document.createElement('canvas').getContext('webgl2'));
            const adapter = navigator.gpu ? await navigator.gpu.requestAdapter().then((found) => Boolean(found), (e) => e.message) : 'none';
            console.warn(`Pam env: webgl2=${webgl} webgpu-adapter=${adapter} workers=${typeof Worker} offscreen=${typeof OffscreenCanvas}`);
            const video = {};
            for (const codec of ['avc1.42E01E', 'hev1.1.6.L93.B0', 'vp09.00.10.08', 'av01.0.04M.08']) {
                const decoder = await globalThis.VideoDecoder?.isConfigSupported({ codec }).then((r) => r.supported, () => 'error');
                video[codec] = `${decoder}/${globalThis.MediaSource?.isTypeSupported(`video/mp4; codecs="${codec}"`)}`;
            }
            const image = {};
            for (const type of ['image/avif', 'image/webp', 'image/jxl', 'image/jpeg', 'image/png']) {
                image[type] = await globalThis.ImageDecoder?.isTypeSupported(type);
            }
            console.warn(`Pam codecs: video ${JSON.stringify(video)} image ${JSON.stringify(image)}`);
            performance
                .getEntriesByType('resource')
                .filter((entry) => /\/api\//.test(entry.name) && !/ads\.|japan\./.test(entry.name))
                .forEach((entry, i) => console.warn(`Pam api ${i}: ${entry.name.slice(0, 120)} ${entry.contentType} ${entry.encodedBodySize}b ${entry.decodedBodySize}b`));
        })();
        performance
            .getEntriesByType('resource')
            .filter((entry) => !/ads\.|analytics|insights|tapioni/.test(entry.name))
            .slice(-15)
            .forEach((entry, i) => console.warn(`Pam failed ${i}: ${entry.initiatorType} ${entry.responseStatus} ${Math.round(entry.duration)}ms ${entry.name.slice(0, 200)}`));
    }
    const clear = [];
    let from = 0;
    for (const [top, bottom] of covered.sort((a, b) => a[0] - b[0])) {
        if (top > from) clear.push({ top: from, bottom: Math.min(top, innerHeight) });
        from = Math.max(from, bottom);
    }
    if (from < innerHeight) clear.push({ top: from, bottom: innerHeight });
    // Suppress retry buttons until the page has had time to auto-render after the taint check
    const loadEnd = performance.getEntriesByType('navigation')[0]?.loadEventEnd;
    const settled = loadEnd > 0 && performance.now() - loadEnd > settleMs;
    // The Kotlin side requests extraction of a specific plate index via the bridge reply
    const extractIndex = parseInt(window.__pamExtract);
    function extractCanvas(c) {
        try {
            const data = c.toDataURL('image/jpeg', 0.92);
            // The browser answers "data:," instead of failing when it has no pixels to give
            if (data.startsWith('data:image/')) return { data };
            if (window.pamEmptyLogged !== extractIndex) {
                window.pamEmptyLogged = extractIndex;
                console.warn(`Pam empty canvas: page ${extractIndex + 1} ${c.width}x${c.height}`);
            }
            return { empty: true };
        } catch {
            return { error: true };
        }
    }
    return {
        scale: devicePixelRatio,
        height: innerHeight,
        clear,
        dismiss,
        plates: [...section.children].map((plate, index) => {
            const canvas = plate.matches('canvas') ? plate : plate.querySelector('canvas');
            const image = canvas ? null : plate.matches('img') ? plate : plate.querySelector('img');
            const rect = (canvas ?? image ?? plate).getBoundingClientRect();
            const button = settled ? plate.querySelector('button') : null;
            const retry = button?.getBoundingClientRect();
            // A canvas without a size has nothing on it, yet or anymore
            const drawn = canvas ? canvas.hasAttribute('width') && canvas.width > 0 && canvas.height > 0 : Boolean(image?.complete && image.naturalWidth);
            return {
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                drawn,
                canvasWidth: canvas ? canvas.width : (image?.naturalWidth ?? 0),
                retry: retry
                    ? (() => {
                          const x = retry.left + retry.width / 2;
                          const y = retry.top + retry.height / 2;
                          return { x, y, clear: y > 0 && y < innerHeight && button.contains(document.elementFromPoint(x, y)) };
                      })()
                    : null,
                ...(drawn && canvas && index === extractIndex ? extractCanvas(canvas) : {}),
            };
        }),
    };
}
