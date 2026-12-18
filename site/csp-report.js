// A browser's report of what the CSP refused (cache.js CSP_REPORT), cut to what a fix needs, for the Worker's log: the
// directive, what was blocked as its origin (https://cdn.example.com) or a keyword ('inline', 'eval', 'data', ...), and
// the page's path without its query or fragment. Nothing else of the report (its full URLs, the source file and line,
// the sample of the refused code, the referrer, the user agent) is logged. Both shapes: report-uri's JSON
// ({"csp-report": {...}}, hyphenated names) and the Reporting API's (an array of {type: "csp-violation", url, body:
// {...}}, camelCase names).

const MAX_REPORTS = 10; // (per request: a page refusing many things sends them in one batch)
const DIRECTIVE = /^[a-z][a-z-]{0,39}$/;
const KEYWORD = /^[a-z][a-z-]{0,29}$/; // (inline, eval, wasm-eval, self, data, blob, trusted-types-policy, ...)

/** The directive's name alone (an old browser's violated-directive may carry the whole directive with its sources). */
function directive(v) {
  const name = typeof v === 'string' ? v.trim().split(/\s+/)[0].toLowerCase() : '';
  return DIRECTIVE.test(name) ? name : '-';
}

/** What was blocked: an http(s)/ws(s) URL's origin, another URL's scheme (data, blob, chrome-extension), or a keyword. */
function blocked(v) {
  if (typeof v !== 'string' || !v.trim()) return '-';
  const s = v.trim().slice(0, 2048);
  if (KEYWORD.test(s.toLowerCase())) return s.toLowerCase();
  try {
    const u = new URL(s);
    if (/^(https?|wss?):$/.test(u.protocol)) return u.origin;
    const scheme = u.protocol.slice(0, -1).toLowerCase();
    return KEYWORD.test(scheme) ? scheme : 'other';
  } catch { return 'other'; }
}

/** The page's path, without its query or fragment (and printable, short); a room's or a challenge's code left out
 *  (/r/-, /vs/-); '-' for a page not on http(s) (a data: document's URL is its content). */
function page(v) {
  if (typeof v !== 'string' || !v) return '-';
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return '-';
    return u.pathname.replace(/^\/(r|vs)\/[^/]+/, '/$1/-').replace(/[^\w\-./~%]/g, '?').slice(0, 200) || '/';
  } catch { return '-'; }
}

/** One report's fields, from either shape's body. */
function fields(r, url) {
  return {
    directive: directive(r['effective-directive'] ?? r.effectiveDirective ?? r['violated-directive'] ?? r.violatedDirective),
    blocked: blocked(r['blocked-uri'] ?? r.blockedURL ?? r.blockedURI),
    page: page(r['document-uri'] ?? r.documentURL ?? url),
  };
}

/** The log lines for a report's body text: one per report (at most MAX_REPORTS), or one saying it was unreadable. */
export function cspLines(text) {
  let j;
  try { j = JSON.parse(text); } catch { return ['csp-report unreadable']; }
  const reports = [];
  if (Array.isArray(j)) {
    for (const r of j) if (r && typeof r === 'object' && r.body && typeof r.body === 'object' && (r.type === undefined || r.type === 'csp-violation')) reports.push(fields(r.body, r.url));
  } else if (j && typeof j === 'object' && j['csp-report'] && typeof j['csp-report'] === 'object') {
    reports.push(fields(j['csp-report']));
  }
  if (!reports.length) return ['csp-report unreadable'];
  return reports.slice(0, MAX_REPORTS).map(f => `csp-report directive=${f.directive} blocked=${f.blocked} page=${f.page}`);
}
