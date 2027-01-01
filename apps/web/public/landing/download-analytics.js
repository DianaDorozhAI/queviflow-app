(() => {
  const id = Number(document.currentScript?.dataset.counter);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const key = 'queviflow-analytics-consent';
  const read = () => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = value => { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } };
  let active = false;
  function enable() {
    if (active) return;
    active = true;
    window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); };
    window.ym.l = Date.now();
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://mc.yandex.ru/metrika/tag.js';
    document.head.appendChild(script);
    window.ym(id, 'init', {clickmap: false, webvisor: false, trackLinks: false});
    const plus = document.getElementById('pr-github-title');
    if (plus && 'IntersectionObserver' in window) {
      const observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        window.ym(id, 'reachGoal', 'plus_pricing_view');
        observer.disconnect();
      });
      observer.observe(plus);
    }
  }
  const labels = () => document.documentElement.lang === 'en'
    ? ['Allow Yandex Metrica to measure visits, download clicks and interactions with the Plus plan?', 'Allow analytics', 'Decline', 'Analytics settings']
    : ['Разрешить Яндекс Метрике учитывать посещения, нажатия на скачивание и действия на странице тарифа Plus?', 'Разрешить аналитику', 'Отказаться', 'Настройки аналитики'];
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.style.cssText = 'text-decoration:underline;cursor:pointer;color:inherit';
  settings.textContent = labels()[3];
  (document.querySelector('footer') || document.body).appendChild(settings);
  let banner;
  function prompt() {
    if (banner) return;
    banner = document.createElement('aside');
    banner.setAttribute('aria-label', labels()[3]);
    banner.style.cssText = 'position:fixed;bottom:12px;left:12px;right:12px;z-index:9999;background:#fff;color:#171717;border:1px solid #555;border-radius:12px;padding:16px;box-shadow:0 2px 12px #0003;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font:16px/1.4 sans-serif';
    const text = document.createElement('span');
    text.textContent = labels()[0];
    banner.appendChild(text);
    const close = () => { banner.remove(); banner = null; };
    [true, false].forEach(allow => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = labels()[allow ? 1 : 2];
      button.style.cssText = 'border:1px solid #555;border-radius:6px;padding:8px 12px;cursor:pointer';
      button.addEventListener('click', () => {
        save(allow ? 'yes' : 'no');
        close();
        if (allow) enable();
        else if (active) location.reload();
      });
      banner.appendChild(button);
    });
    document.body.appendChild(banner);
  }
  settings.addEventListener('click', prompt);
  if (read() === 'yes') enable();
  else if (read() !== 'no') prompt();
  document.addEventListener('click', event => {
    if (!active || !window.ym) return;
    const element = event.target.closest?.('[data-download], [data-plus-goal]');
    if (!element) return;
    const goal = element.dataset.plusGoal || 'download_' + element.dataset.download;
    window.ym(id, 'reachGoal', goal);
  });
  new MutationObserver(() => {
    settings.textContent = labels()[3];
    if (banner) { banner.remove(); banner = null; prompt(); }
  }).observe(document.documentElement, {attributes: true, attributeFilter: ['lang']});
})();
