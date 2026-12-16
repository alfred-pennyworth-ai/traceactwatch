// Optional enhancements stay private; the script also works when loaded in the head.
(() => {
  document.documentElement.classList.add('ds-js');

  function init() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches ||
        !('IntersectionObserver' in window)) return;

    function count(element) {
      if (!element.hasAttribute('data-ds-count')) return;
      const original = element.textContent;
      const trimmed = original.trim();
      // Currency, grouping and percentage strings are deliberately left intact.
      if (!/^\d+(\.\d+)?$/.test(trimmed)) return;
      const value = Number(trimmed);
      const decimals = (trimmed.split('.')[1] || '').length;
      if (!Number.isFinite(value) || decimals > 100) return;
      const start = performance.now();
      function tick(now) {
        const progress = Math.max(0, Math.min((now - start) / 800, 1));
        element.textContent = progress === 1
          ? original
          : (value * progress).toFixed(decimals);
        if (progress < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target;
        element.classList.remove('ds-pending');
        if (element.hasAttribute('data-ds-reveal')) {
          element.classList.add('ds-revealing');
        }
        observer.unobserve(element);
        count(element);
      }
    }, { threshold: 0 });

    document.querySelectorAll('[data-ds-reveal], [data-ds-count]').forEach(element => {
      const rect = element.getBoundingClientRect();
      // Initial viewport content is shown immediately, without any animation.
      if (rect.top < window.innerHeight && rect.bottom >= 0) return;
      if (element.hasAttribute('data-ds-reveal')) {
        element.classList.add('ds-pending');
      }
      observer.observe(element);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
