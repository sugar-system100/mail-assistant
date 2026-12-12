// مساعد البريد — content script على Gmail
(function () {
  if (window.__mabLoaded) return;
  window.__mabLoaded = true;

  const BTN_ID = 'mab-fab';
  const PANEL_ID = 'mab-panel';

  function txt(el) {
    if (!el) return '';
    return String(el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
  }

  // لو عنوان المحادثة لسه مرسومش، ناخده من عنوان التاب: "الموضوع - الإيميل - Gmail"
  function subjectFromTitle() {
    const t = String(document.title || '');
    const m = t.match(/^(.*?)\s+-\s+[^\s@]+@[^\s@]+\s+-\s+Gmail\s*$/);
    return m && m[1] ? m[1].trim() : '';
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // المحادثة المفتوحة: بناخد آخر div.adn ظاهر فعلاً في الصفحة
  // (مش أي حاجة مخفية من محادثة قديمة، ومش نافذة الكتابة)
  function pickThreadEl() {
    const all = Array.prototype.slice.call(document.querySelectorAll('div.adn'));
    const usable = all.filter(function (el) {
      return isVisible(el) && el.querySelector('div.a3s');
    });
    if (!usable.length) return null;
    return usable[usable.length - 1];
  }

  // قراءة الرسالة/المحادثة المفتوحة من صفحة Gmail
  function extractThread() {
    const main = document.querySelector('div[role="main"]') || document.body;
    let threadEl = pickThreadEl();
    if (!threadEl) threadEl = main.querySelector('div.a3s') ? main : null;
    if (!threadEl) return null;
    const subject = txt(threadEl.querySelector('h2.hP')) || txt(main.querySelector('h2.hP')) || subjectFromTitle();

    const messages = [];
    const blocks = threadEl.querySelectorAll('div.gs');
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.closest('[role="dialog"]')) continue;
      const bodyEl = b.querySelector('div.a3s') || b.querySelector('.a3s');
      if (!bodyEl) continue;
      const body = txt(bodyEl);
      if (!body) continue;
      const fromEl = b.querySelector('span.gD[email]') || b.querySelector('[email]');
      const name = fromEl ? (fromEl.getAttribute('name') || txt(fromEl)) : '';
      const email = fromEl ? (fromEl.getAttribute('email') || '') : '';
      const dateEl = b.querySelector('span.g3') || b.querySelector('[title][aria-label]');
      const date = dateEl ? (dateEl.getAttribute('title') || txt(dateEl)) : '';
      let from = '';
      if (name && email) from = name + ' <' + email + '>';
      else from = name || email;
      messages.push({ from: from, date: date, body: body });
    }

    // لو الشكل اتغير، نجيب نص الرسائل اللي جوه نفس المحادثة بس
    if (!messages.length) {
      const bodies = threadEl.querySelectorAll('div.a3s');
      for (let i = 0; i < bodies.length; i++) {
        const t = txt(bodies[i]);
        if (t) messages.push({ from: '', date: '', body: t });
      }
    }

    if (!messages.length) return null;
    return { subject: subject, messages: messages, url: location.href };
  }

  // الأرقام العربية بتتعرض مقلوبة في سياق RTL، فنحوّلها لأرقام إنجليزية
  const AR_D = '\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669';
  const FA_D = '\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9';
  function fixDigits(s) {
    return String(s == null ? '' : s)
      .replace(/\u066A/g, '%').replace(/\u066B/g, '.').replace(/\u066C/g, ',')
      .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, function (ch) {
      const i = AR_D.indexOf(ch);
      if (i >= 0) return String(i);
      const j = FA_D.indexOf(ch);
      return j >= 0 ? String(j) : ch;
    });
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function closePanel() {
    const p = document.getElementById(PANEL_ID);
    if (p) p.remove();
  }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).catch(function () { return legacyCopy(t); });
    }
    return Promise.resolve(legacyCopy(t));
  }

  function legacyCopy(t) {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }

  function openOptions() {
    try { chrome.runtime.sendMessage({ type: 'MAB_OPEN_OPTIONS' }); } catch (e) {}
  }

  function showPanel() {
    closePanel();
    const panel = el('div', 'mab-panel');
    panel.id = PANEL_ID;
    panel.setAttribute('dir', 'rtl');

    const head = el('div', 'mab-head');
    const title = el('div', 'mab-title', 'مساعد البريد');
    const close = el('button', 'mab-close', '×');
    close.title = 'إغلاق';
    close.addEventListener('click', closePanel);
    head.appendChild(title);
    head.appendChild(close);
    panel.appendChild(head);

    const body = el('div', 'mab-body');
    panel.appendChild(body);
    document.body.appendChild(panel);
    return { panel: panel, body: body };
  }

  function section(parent, label, text, opts) {
    opts = opts || {};
    const wrap = el('div', 'mab-sec');
    const h = el('div', 'mab-label', label);
    wrap.appendChild(h);
    const p = el('div', opts.mono ? 'mab-text mab-reply' : 'mab-text', text || '—');
    wrap.appendChild(p);
    if (opts.copy) {
      const btn = el('button', 'mab-copy', 'انسخ الرد');
      btn.addEventListener('click', function () {
        copyText(text || '').then(function () {
          btn.textContent = 'اتنسخ ✓';
          setTimeout(function () { btn.textContent = 'انسخ الرد'; }, 2000);
        });
      });
      wrap.appendChild(btn);
    }
    parent.appendChild(wrap);
  }

  function renderError(body, res) {
    clear(body);
    const box = el('div', 'mab-err', res.message || 'حصل خطأ.');
    body.appendChild(box);
    if (res.code === 'NO_KEY' || res.code === 'AUTH' || res.code === 'MODEL') {
      const btn = el('button', 'mab-primary', 'افتح الإعدادات');
      btn.addEventListener('click', openOptions);
      body.appendChild(btn);
    }
    const retry = el('button', 'mab-ghost', 'جرب تاني');
    retry.addEventListener('click', function () { runAnalysis(); });
    body.appendChild(retry);
    if (res.detail) {
      const d = el('div', 'mab-detail', String(res.detail).slice(0, 300));
      body.appendChild(d);
    }
  }

  function renderResult(body, res) {
    clear(body);
    const th = el('div', 'mab-thread', res.subject ? 'الموضوع: ' + res.subject : 'بدون موضوع');
    body.appendChild(th);
    const src = el('div', 'mab-src', (res.count || 0) + ' رسالة · ' + (res.model || '') + (res.truncated ? ' · النص اتقص' : ''));
    body.appendChild(src);
    section(body, 'خلاصة قصيرة', fixDigits(res.summary));
    section(body, 'المطلوب مني', fixDigits(res.actions));
    section(body, 'رد مقترح', fixDigits(res.reply), { copy: true, mono: true });
    const again = el('button', 'mab-ghost', 'جرب تاني');
    again.addEventListener('click', function () { runAnalysis(); });
    body.appendChild(again);
  }

  let current = null;

  function loadingBox() {
    const loading = el('div', 'mab-loading');
    loading.appendChild(el('div', 'mab-spin'));
    loading.appendChild(el('div', 'mab-loading-t', 'بقرا الرسالة...'));
    return loading;
  }

  function runAnalysis() {
    const ui = showPanel();
    clear(ui.body);
    ui.body.appendChild(loadingBox());

    function send(thread) {
      chrome.runtime.sendMessage({ type: 'MAB_ANALYZE', thread: thread }, function (res) {
        if (chrome.runtime.lastError) {
          renderError(ui.body, { message: 'الإضافة مش شغالة صح. اعمل refresh لصفحة Gmail وجرب تاني.', detail: chrome.runtime.lastError.message });
          return;
        }
        if (!res) {
          renderError(ui.body, { message: 'مفيش رد من الإضافة. جرب تاني.' });
          return;
        }
        if (res.ok) {
          res.subject = thread.subject;
          res.count = thread.messages.length;
          renderResult(ui.body, res);
        } else {
          renderError(ui.body, res);
        }
      });
    }

    // لو الصفحة لسه بترسم، بنستنى ونحاول تاني (مرتين كحد أقصى)
    function attempt(tries) {
      const thread = extractThread();
      if (!thread || !thread.messages.length) {
        if (tries > 0) {
          setTimeout(function () { attempt(tries - 1); }, 800);
          return;
        }
        renderError(ui.body, { message: 'مفيش رسالة مفتوحة. افتح رسالة الأول وجرب تاني.', code: 'EMPTY' });
        return;
      }
      current = thread;
      send(thread);
    }

    attempt(2);
  }


  function ensureButton() {
    if (document.getElementById(BTN_ID)) return;
    const btn = el('button', 'mab-fab', 'مساعد');
    btn.id = BTN_ID;
    btn.title = 'لخص الرسالة المفتوحة واقترح رد';
    btn.addEventListener('click', runAnalysis);
    document.body.appendChild(btn);
  }

  ensureButton();
  // Gmail صفحة واحدة بتتغير من غير reload — نتأكد إن الزرار موجود
  setInterval(ensureButton, 2000);
})();
