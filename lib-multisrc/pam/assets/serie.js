// What the series page shows right now: its details, the open tab, the chapter rows on screen and where its controls are.
() => {
    const main = document.querySelector('main');
    const h1 = main && main.querySelector('h1');
    if (!h1) return null;

    const text = (el) => (el ? el.textContent.trim() : '');
    // A control's centre, and whether a tap there reaches it rather than an ad or a toolbar over it
    const at = (el) => {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return { x, y, clear: y > 0 && y < innerHeight && el.contains(document.elementFromPoint(x, y)) };
    };
    // Labels in the site's two languages
    const labels = {
        drawnBy: ['Drawn by', 'Dessiné par'],
        rating: ['Rating', 'Note'],
        chapters: ['Chapters', 'Chapitres'],
        accountRequired: ['Account required', 'Compte requis'],
    };
    const fields = [...main.querySelectorAll('div > span:first-child + span')];
    const field = (names) => fields.find((value) => names.includes(text(value.previousElementSibling)));
    const links = (el, selector) => (el ? [...new Set([...el.querySelectorAll(selector)].map(text).filter(Boolean))] : []);
    const statuses = {
        ongoing: ['ongoing', 'en cours'],
        upcoming: ['upcoming', 'à venir'],
        finished: ['finished', 'completed', 'terminé'],
        dropped: ['dropped', 'abandonné'],
        onhold: ['on hold', 'en pause'],
    };

    // Synopsis and Information tabs, above the open panel. The site draws their labels and those of the
    // Information rows with its stylesheet, and may wrap the tab bar, so they are found by their layout alone.
    const tabs = [...main.querySelectorAll('button:first-child + button:last-child')]
        .map((button) => {
            let bar = button.parentElement;
            for (let i = 0; i < 3 && bar !== main && !bar.nextElementSibling; i++) bar = bar.parentElement;
            return { button, panel: bar.nextElementSibling };
        })
        .find(({ panel }) => panel?.matches('p, div'));
    const panel = tabs?.panel;
    const values = panel ? [...panel.querySelectorAll(':scope > div > span:first-child + span:last-child')] : [];
    const altTitles = values.find((value) => value.querySelector(':scope > [aria-hidden="true"]'));
    const status = values
        .map((value) => text(value).toLowerCase())
        .map((value) => Object.keys(statuses).find((key) => statuses[key].includes(value)))
        .find(Boolean);

    // Credits under the title: names after a "written by" label, then after a "drawn by" one
    const credits = { author: [], artist: [] };
    let credit = 'author';
    for (const el of h1.parentElement.querySelector('a[href*="search="]')?.parentElement.children ?? []) {
        if (el.matches('a')) credits[credit].push(text(el));
        else credit = labels.drawnBy.includes(text(el)) ? 'artist' : 'author';
    }

    const info = values.length
        ? {
              altTitles: altTitles ? [...altTitles.children].filter((span) => !span.ariaHidden).map(text) : [],
              author: [...new Set(credits.author)],
              artist: [...new Set(credits.artist)],
              year: values.map(text).find((value) => /^\d{4}$/.test(value)) ?? null,
              status: status ?? null,
              genres: links(main, 'a[href*="include_genres="]'),
          }
        : null;

    // Chapter rows: links holding a name block and a views/age block
    const rows = [...main.querySelectorAll('a[href*="/chapter/"]')].filter(
        (row) => row.children.length >= 2 && row.lastElementChild.children.length >= 2,
    );
    // Chapter pager under the rows. Walk up from the first row to find it as a sibling. The pager may use a mix of
    // <button> (prev/next arrows) and <a> (page numbers), so look for a container with 3+ clickable children.
    let pager = null;
    for (let el = rows[0]?.parentElement; el && el !== main; el = el.parentElement) {
        for (let sib = el.nextElementSibling; sib; sib = sib.nextElementSibling) {
            const clickable = sib.querySelectorAll('button, a');
            if (clickable.length > 2) { pager = sib; break; }
        }
        if (pager) break;
    }
    // The pager's interactive elements: prev, page numbers, then next. Filter out chapter links that may be nearby.
    const controls = pager ? [...pager.querySelectorAll('button, a[href]')].filter(
        (el) => !el.closest('a[href*="/chapter/"]') && !el.closest('a[href*="/serie/"]'),
    ) : [];
    // The site marks the open page with one more element in its button/link
    const numbers = controls.slice(1, -1);
    const fewest = numbers.length ? Math.min(...numbers.map((el) => el.childElementCount)) : 0;
    const activeNumber = numbers.find((el) => el.childElementCount > fewest);
    const page = activeNumber ? parseInt(text(activeNumber), 10) || 1 : 1;
    const last = controls[controls.length - 1];
    const next = controls.length > 2 && last && !(last.disabled || last.getAttribute('aria-disabled') === 'true') ? last : null;

    return {
        title: text(h1),
        cover:
            [...main.querySelectorAll('img')].find((img) => img.alt === text(h1))?.src ??
            main.querySelector('video[poster]')?.poster ??
            null,
        synopsis: panel && !info ? panel.innerText.trim() || null : null,
        info,
        infoTab: tabs && !info ? at(tabs.button) : null,
        types: links(main, 'a[href*="include_types="]'),
        teams: links(main, 'a[href^="/team/"]'),
        rating: text(field(labels.rating)) || null,
        chapterCount: field(labels.chapters) ? Number(text(field(labels.chapters)).replace(/\D/g, '')) : null,
        page,
        chapters: rows.map((row) => {
            const parts = row.children;
            const nameBox = parts[parts.length - 2];
            return {
                path: row.getAttribute('href'),
                name: text(nameBox.querySelector('div > span')),
                title: text(nameBox.querySelector('span[title]')) || null,
                premium: Boolean(row.querySelector('[style*="--premium"]')),
                account: [...row.querySelectorAll('span')].some((span) => labels.accountRequired.includes(text(span))),
                age: text(parts[parts.length - 1].lastElementChild) || null,
            };
        }),
        next: next ? at(next) : null,
        _pagerDebug: {
            hasPager: !!pager,
            controlCount: controls.length,
            controlTags: controls.map((el) => el.tagName + ':' + text(el).substring(0, 10)),
            parentChain: (() => {
                const chain = [];
                for (let el = rows[0]?.parentElement; el && el !== main; el = el.parentElement) {
                    const sibs = [];
                    for (let s = el.nextElementSibling; s && sibs.length < 3; s = s.nextElementSibling) {
                        sibs.push(s.tagName + '[' + s.querySelectorAll('button,a').length + ']');
                    }
                    chain.push(el.tagName + '->' + sibs.join(','));
                }
                return chain;
            })(),
        },
        viewport: { width: innerWidth, height: innerHeight },
        scale: devicePixelRatio,
    };
}
