// SPDX-License-Identifier: GPL-2.0-or-later
//
// Matching and ranking, kept free of GNOME imports so it is easy to follow.

/**
 * Lower case without accents, so "zotero" finds "Zotéro" and "a" finds "Ä".
 *
 * @param {string} s - any text
 * @returns {string}
 */
export function fold(s) {
    return (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

// Positions where a word starts: after a non-letter, or a lower→upper change
// ("VSCode" → V, C). Computed on the original text, used on the folded one.
function wordStarts(original) {
    const starts = new Set([0]);
    for (let i = 1; i < original.length; i++) {
        const prev = original[i - 1], ch = original[i];
        if (!/[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(ch))
            starts.add(i);
        else if (/\p{Ll}/u.test(prev) && /\p{Lu}/u.test(ch))
            starts.add(i);
    }
    return starts;
}

/**
 * How well one search word matches one text, 0 for no match.
 * Whole text 100, start of text 90, start of a word 75, anywhere 55,
 * letters in order (fuzzy) 10–35.
 *
 * @param {string} token - one folded search word
 * @param {string} text - the text as shown
 * @returns {number}
 */
export function matchScore(token, text) {
    const s = fold(text);
    if (!token || !s)
        return 0;
    if (s === token)
        return 100;
    if (s.startsWith(token))
        return 90;
    const starts = wordStarts(text.normalize('NFD').replace(/\p{M}/gu, ''));
    let at = s.indexOf(token);
    if (at >= 0) {
        for (let i = at; i >= 0; i = s.indexOf(token, i + 1)) {
            if (starts.has(i))
                return 75;
        }
        return 55;
    }
    if (token.length < 2)
        return 0;
    // Fuzzy: every letter in order. Letters at word starts and runs of
    // neighbouring letters count more; long gaps count less.
    let score = 0, last = -1;
    at = 0;
    for (const ch of token) {
        const i = s.indexOf(ch, at);
        if (i < 0)
            return 0;
        score += starts.has(i) ? 3 : i === last + 1 ? 2 : 0;
        last = i;
        at = i + 1;
    }
    return Math.max(10, Math.min(35, 10 + score * 2 - Math.floor((last - token.length) / 4)));
}

/**
 * Score of a whole query against an item's fields. Every word of the query must
 * match some field; the best field counts, scaled by the field's weight.
 *
 * @param {string[]} tokens - folded search words
 * @param {Array<[string, number]>} fields - [text, weight] pairs
 * @returns {number} 0 when some word matches nothing
 */
export function scoreFields(tokens, fields) {
    let total = 0;
    for (const t of tokens) {
        let best = 0;
        for (const [text, weight] of fields)
            best = Math.max(best, matchScore(t, text) * weight);
        if (best === 0)
            return 0;
        total += best;
    }
    return total / tokens.length;
}

/**
 * Splits a query into folded words.
 *
 * @param {string} query - text in the search box
 * @returns {string[]}
 */
export function tokenize(query) {
    return fold(query).split(/\s+/).filter(Boolean);
}
