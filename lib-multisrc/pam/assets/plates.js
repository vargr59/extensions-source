// Where the reader's page plates are on screen and which ones it has drawn.
(settleMs) => {
    // The reader sits in a shadow root of the chapter's article: its plates are the children of the element holding
    // the most pages
    const host = document.querySelector('main article');
    const root = host?.shadowRoot;
    let section = null;
    let most = 0;
    for (const el of root?.querySelectorAll('*') ?? []) {
        const pages = [...el.children].filter((child) => child.matches('canvas, img') || child.querySelector('canvas, img')).length;
        if (pages > most) {
            section = el;
            most = pages;
        }
    }
    const state = `article=${Boolean(host)} root=${Boolean(root)} plates=${most}`;
    if (state !== window.pamReaderState) {
        window.pamReaderState = state;
        const markup = root ? root.innerHTML.replace(/\s+(class|style)="[^"]*"/g, '').replace(/src="data:[^"]*"/g, 'src="data"').slice(0, 3000) : '';
        console.info(`Pam reader: ${state} ${markup}`);
    }
    // The reader draws its plates once the site's scripts have its page list
    if (host && !section) return null;
    // No reader: the site's own check before reading, or, once the page has settled, a chapter it keeps for accounts
    if (!section) {
        const gate = { scale: devicePixelRatio, height: innerHeight, clear: [], plates: [] };
        if (document.getElementById('captcha-container')) return { ...gate, gate: 'check' };
        const settled = performance.now() - performance.getEntriesByType('navigation')[0].loadEventEnd > settleMs;
        return settled && document.querySelector('main') ? { ...gate, gate: 'locked' } : null;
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
    const clear = [];
    let from = 0;
    for (const [top, bottom] of covered.sort((a, b) => a[0] - b[0])) {
        if (top > from) clear.push({ top: from, bottom: Math.min(top, innerHeight) });
        from = Math.max(from, bottom);
    }
    if (from < innerHeight) clear.push({ top: from, bottom: innerHeight });
    return {
        scale: devicePixelRatio,
        height: innerHeight,
        clear,
        dismiss,
        plates: [...section.children].map((plate) => {
            const canvas = plate.matches('canvas') ? plate : plate.querySelector('canvas');
            const image = canvas ? null : plate.matches('img') ? plate : plate.querySelector('img');
            const rect = (canvas ?? image ?? plate).getBoundingClientRect();
            // The plate's own reload button after a failed page
            const button = plate.querySelector('button');
            const retry = button?.getBoundingClientRect();
            return {
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                drawn: canvas ? canvas.hasAttribute('width') : Boolean(image?.complete && image.naturalWidth),
                canvasWidth: canvas ? canvas.width : (image?.naturalWidth ?? 0),
                retry: retry
                    ? (() => {
                          const x = retry.left + retry.width / 2;
                          const y = retry.top + retry.height / 2;
                          return { x, y, clear: y > 0 && y < innerHeight && button.contains(document.elementFromPoint(x, y)) };
                      })()
                    : null,
            };
        }),
    };
}
