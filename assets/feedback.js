/* Shared feedback widget. No network requests are made by this script. */
(function () {
  function selectorFor(el) {
    const steps = [];
    for (; el && steps.length < 4; el = el.parentElement) {
      if (el.id) {
        const matches = [...el.ownerDocument.querySelectorAll('[id]')].filter(n => n.id === el.id);
        if (matches.length === 1) { steps.unshift('#' + CSS.escape(el.id)); break; }
      }
      const tag = el.tagName.toLowerCase();
      if (tag === 'body') { steps.unshift('body'); break; }
      const siblings = el.parentElement ? [...el.parentElement.children].filter(n => n.tagName === el.tagName) : [el];
      steps.unshift(`${tag}:nth-of-type(${siblings.indexOf(el) + 1})`);
    }
    return steps.join(' > ');
  }
  const cut = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');
  function issueURL(repo, context, comment) {
    const limitFor = key => key === 'URL' || key === 'user agent' ? 500 : 300;
    context = Object.fromEntries(Object.entries(context).map(([key, value]) => [key, cut(value, limitFor(key))]));
    let note = comment.trim(), snippet = context.text || '';
    function build() {
      const title = `[feedback] ${context.path}: ${cut(note, 60)}`.replace(/\s+/g, ' ');
      const body = `${note}\n\n## Context\n` + Object.entries({...context, ...(snippet === undefined ? {} : {text: snippet})}).map(([k,v]) => `- ${k}: ${v}`).join('\n') + '\n\nScreenshot: paste one here if helpful';
      return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
    }
    let url = build();
    // Keep the longest code-point prefix that fits, including its cut marker.
    function shrink(value, marker, assign) {
      const points = Array.from(value);
      let low = 1, high = Math.min(7000, points.length - 1), best = '';
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidate = points.slice(0, mid).join('') + marker;
        assign(candidate);
        if (build().length < 7000) { best = candidate; low = mid + 1; }
        else high = mid - 1;
      }
      assign(best); url = build();
    }
    if (url.length >= 7000) shrink(snippet, '…', value => { snippet = value; });
    for (const key of ['user agent', 'title', 'URL', 'viewport', 'position', 'rel_x', 'rel_y']) {
      if (url.length < 7000) break;
      delete context[key]; url = build();
    }
    if (url.length >= 7000) shrink(note, ' …(truncated)', value => { note = value; });
    if (comment.trim() && !note) {
      // Preserve useful feedback even when a marked prefix cannot fit.
      context = {path: context.path, selector: context.selector};
      snippet = undefined; note = cut(comment.trim(), 200);
      url = build();
    }
    if (url.length >= 7000 || (comment.trim() && !note)) throw new RangeError('Feedback URL exceeds limit');
    return url;
  }
  if (typeof module === 'object') module.exports = {selectorFor, issueURL};
  if (typeof document === 'undefined') return;
  const repo = document.currentScript?.dataset?.repo;
  if (!repo) return;
  const ui = (tag, cls) => {
    const el = document.createElement(tag);
    el.dataset.feedbackUi = ''; el.className = cls;
    return el;
  };
  const button = ui('button', 'feedback-toggle');
  button.textContent = 'Feedback'; button.title = 'Toggle feedback mode (Esc to exit)';
  button.setAttribute('aria-pressed', 'false');
  const highlight = ui('div', 'feedback-highlight'); highlight.hidden = true;
  const label = document.createElement('span'); highlight.append(label);
  const status = ui('div', 'feedback-status'); status.setAttribute('aria-live', 'polite');
  document.body.append(button, highlight, status);
  let active = false, popover, wholePageSession = false, statusTimer;
  function close(exitWholePage = true) {
    if (!popover) return;
    popover.remove(); popover = null;
    if (exitWholePage && wholePageSession) mode(false);
    wholePageSession = false;
    if (exitWholePage) button.focus();
  }
  function mode(value) {
    active = value; document.body.classList.toggle('feedback-mode', active);
    button.setAttribute('aria-pressed', String(active)); highlight.hidden = true;
  }
  function open(el, x, y, wholePage = false) {
    close(false); wholePageSession = wholePage; highlight.hidden = true;
    const rect = el.getBoundingClientRect();
    const context = {
      path: location.pathname, URL: location.href, title: document.title,
      selector: wholePage ? 'body' : selectorFor(el), text: wholePage ? '' : cut((el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim(), 300),
      viewport: `${innerWidth}x${innerHeight}`, position: `${x},${y}`,
      rel_x: rect.width ? ((x - rect.left) / rect.width).toFixed(2) : '0.00',
      rel_y: rect.height ? ((y - rect.top) / rect.height).toFixed(2) : '0.00',
      'user agent': navigator.userAgent, timestamp: new Date().toISOString()
    };
    const commit = document.querySelector('meta[name="build-commit"]');
    if (commit) context['build commit'] = commit.content;
    popover = ui('div', 'feedback-popover');
    popover.setAttribute('role', 'dialog'); popover.setAttribute('aria-label', 'New feedback note');
    const heading = document.createElement('label'); heading.textContent = 'Note'; heading.htmlFor = 'feedback-comment';
    const quote = document.createElement('blockquote'); quote.textContent = cut(context.text, 140); quote.hidden = !context.text;
    const textarea = document.createElement('textarea'); textarea.id = 'feedback-comment'; textarea.placeholder = 'What should change?';
    textarea.setAttribute('aria-label', 'Feedback comment'); textarea.autofocus = true;
    const meta = document.createElement('small'); meta.textContent = `${context.path} · ${context.selector}`;
    const actions = document.createElement('div'); actions.className = 'feedback-actions';
    const cancel = document.createElement('button'); cancel.textContent = 'Cancel'; cancel.onclick = () => close();
    const submit = document.createElement('button'); submit.textContent = 'Open GitHub issue'; submit.className = 'feedback-primary';
    const link = document.createElement('a'); link.textContent = 'See open feedback ↗';
    link.href = `https://github.com/${repo}/issues?q=${encodeURIComponent('is:issue is:open in:title "[feedback]"')}`; link.target = '_blank'; link.rel = 'noopener';
    function send() {
      errorStatus.textContent = '';
      try {
        if (!textarea.value.trim()) { textarea.focus(); return; }
        const url = issueURL(repo, context, textarea.value);
        const w = window.open(url, '_blank');
        if (!w) {
          let fallback = popover.querySelector('.feedback-fallback');
          if (!fallback) { fallback = document.createElement('a'); fallback.className = 'feedback-fallback'; popover.append(fallback); }
          fallback.onclick = () => { report(); close(); };
          fallback.textContent = 'Open GitHub issue draft'; fallback.href = url; fallback.target = '_blank'; fallback.rel = 'noopener';
          return;
        }
        try { w.opener = null; } catch { /* Optional window access. */ }
        report(); close();
      } catch (error) {
        errorStatus.textContent = `Could not open issue draft: ${error?.message || error}`;
      }
    }
    function report() {
      try { window.posthog?.capture('feedback_issue_opened', {path: context.path, selector: context.selector}); } catch { /* Optional analytics. */ }
      clearTimeout(statusTimer);
      status.textContent = '';
      statusTimer = setTimeout(() => {
        status.textContent = 'Opened a GitHub issue draft in a new tab';
        statusTimer = setTimeout(() => { status.textContent = ''; }, 5000);
      }, 50);
    }
    const errorStatus = document.createElement('small'); errorStatus.setAttribute('role', 'status');
    submit.onclick = send;
    textarea.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send(); } });
    actions.append(cancel, submit); popover.append(heading, quote, textarea, meta, actions, link, errorStatus); document.body.append(popover);
    popover.style.left = `${Math.max(8, Math.min(x, innerWidth - popover.offsetWidth - 8))}px`;
    popover.style.top = `${Math.max(8, Math.min(y, innerHeight - popover.offsetHeight - 8))}px`;
    textarea.focus();
  }
  button.onclick = event => { if (event.detail === 0 && !active) { mode(true); open(document.body, 0, 0, true); } else { const next = !active; close(); mode(next); } };
  document.addEventListener('mousemove', event => {
    if (!active || popover || event.target.closest('[data-feedback-ui]')) { highlight.hidden = true; return; }
    const el = event.target, rect = el.getBoundingClientRect();
    Object.assign(highlight.style, {left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`});
    label.textContent = el.tagName.toLowerCase() + (el.classList[0] ? '.' + el.classList[0] : ''); highlight.hidden = false;
  });
  document.addEventListener('click', event => {
    if (!active || event.target.closest('[data-feedback-ui]')) return;
    event.preventDefault(); event.stopPropagation(); open(event.target, event.clientX, event.clientY);
  }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { if (popover) close(); else mode(false); } });
})();
