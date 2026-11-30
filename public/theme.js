// Display theme (auto, light, dark). Loaded in <head> to set <html data-theme> before first paint.
// Stores display preferences only (item 4 of "what may be stored in the browser" in AGENTS.md, Critical rule 1).
(function () {
  var KEY = 'flop-ai-chat:theme';
  var ORDER = ['system', 'light', 'dark'];
  var root = document.documentElement;

  function read() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch {
      // If storage cannot be read, follow the OS setting
      return 'system';
    }
  }

  function apply(mode) {
    if (mode === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', mode);
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      var label = (b.getAttribute('data-label-prefix') || '') + ': ' + (b.getAttribute('data-label-' + mode) || mode);
      b.setAttribute('aria-label', label);
      b.setAttribute('title', label);
      b.setAttribute('data-mode', mode);
    }
  }

  // Keep the current value so the theme can still be switched within this page in browsers that cannot store it
  var current = read();
  apply(current);

  document.addEventListener('DOMContentLoaded', function () {
    apply(current);
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-theme-toggle]') : null;
      if (!b) return;
      var next = ORDER[(ORDER.indexOf(current) + 1) % ORDER.length];
      current = next;
      try {
        if (next === 'system') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, next);
      } catch {
        // If it cannot be stored, switch the display for this page only
      }
      apply(next);
    });
  });

  // Follow a change made in another tab
  window.addEventListener('storage', function (e) {
    if (e.key !== KEY) return;
    current = read();
    apply(current);
  });
})();
