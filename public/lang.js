// Default language. When someone opens an English page (/ etc.) from outside and the browser's first language is Japanese, redirect to the same page under /ja/.
// No server (Functions). Nothing is stored (no cookie, no localStorage).
// Navigation inside the site (including the language switch link) is not redirected, so Japanese users can still choose English.
// Crawlers (no language given, or English) are not redirected. ?lang=en is not redirected either.
(function () {
  try {
    var ref = document.referrer;
    if (ref && new URL(ref).origin === location.origin) return;
    if (/(?:^|[?&])lang=en(?:&|$)/.test(location.search.slice(1))) return;
    var langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ''];
    if (!/^ja\b/i.test(String(langs[0] || ''))) return;
    location.replace('/ja' + location.pathname + location.search + location.hash);
  } catch {
    // If the language cannot be determined, stay on English
  }
})();
