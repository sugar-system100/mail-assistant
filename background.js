// مساعد البريد — service worker
// كل نداءات الشبكة بتحصل هنا (مش جوه صفحة Gmail) عشان مفيش مشاكل CORS أو CSP.

const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const API_BASE = 'https://api.groq.com/openai/v1';
const MAX_CHARS = 6000; // حد آمن تحت الـ8000 توكن/دقيقة في الفري تير

const SYSTEM_PROMPT = [
  'أنت مساعد يقرأ رسائل البريد الإلكتروني ويرد بالعربية المصرية المبسطة.',
  'اقرأ الرسالة أو المحادثة اللي هتوصلك وارجع JSON فقط بدون أي كلام إضافي، بالشكل ده بالظبط:',
  '{"summary":"خلاصة قصيرة في سطرين أو تلاتة بالعربي",',
  '"actions":"المطلوب من صاحب البريد بالعربي، كل نقطة في سطر لوحدها. لو مفيش حاجة مطلوبة اكتب: مفيش حاجة مطلوبة",',
  '"reply":"رد جاهز للإرسال، بنفس لغة الرسالة الأصلية (عربي لو الرسالة عربي، إنجليزي لو الرسالة إنجليزي)، بنفس نبرتها، وبدون مقدمات زيادة"}',
  'قواعد: متخترعش أي تفاصيل مش موجودة في الرسالة. الرد يبقى قصير ومحدد. أي أسعار أو مواعيد أو أسماء انقلها زي ما هي، واكتب كل الأرقام بأرقام إنجليزية (0-9) مش عربية.'
].join('\n');

async function getSettings() {
  const s = await chrome.storage.local.get({ groqKey: '', model: DEFAULT_MODEL });
  const key = String(s.groqKey || '').trim();
  let model = String(s.model || '').trim();
  if (!model) model = DEFAULT_MODEL;
  return { key, model };
}

function buildInput(thread) {
  const msgs = (thread && thread.messages ? thread.messages : []).filter(function (m) {
    return m && String(m.body || '').trim();
  });
  if (!msgs.length) return '';
  const parts = [];
  if (thread.subject) parts.push('الموضوع: ' + String(thread.subject).trim());
  const multi = msgs.length > 1;
  msgs.forEach(function (m, i) {
    const head = [];
    if (multi) head.push('رسالة ' + (i + 1));
    if (m.from) head.push('من: ' + String(m.from).trim());
    if (m.date) head.push('التاريخ: ' + String(m.date).trim());
    parts.push((head.length ? head.join(' | ') + '\n' : '') + String(m.body).trim());
  });
  let text = parts.join('\n\n---\n\n');
  if (text.length > MAX_CHARS) {
    const headLen = Math.floor(MAX_CHARS * 0.3);
    text =
      text.slice(0, headLen) +
      '\n\n[... جزء من وسط الرسالة اتشال للاختصار ...]\n\n' +
      text.slice(text.length - (MAX_CHARS - headLen));
  }
  return text;
}

function parseResult(content) {
  let t = String(content || '').trim();
  t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```$/, '').trim();
  let obj = null;
  try {
    obj = JSON.parse(t);
  } catch (e) {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { obj = JSON.parse(t.slice(a, b + 1)); } catch (e2) { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const str = function (v) { return typeof v === 'string' ? v.trim() : ''; };
  const summary = str(obj.summary) || str(obj['الخلاصة']) || str(obj.ملخص);
  const actions = str(obj.actions) || str(obj['المطلوب']) || str(obj.todo);
  const reply = str(obj.reply) || str(obj['الرد']) || str(obj.reply_draft);
  if (!summary && !actions && !reply) return null;
  return { summary: summary, actions: actions, reply: reply };
}

function httpError(status, data, retryAfter) {
  const detail = (data && data.error && (data.error.message || data.error.code)) || '';
  if (status === 401 || status === 403) {
    return { ok: false, code: 'AUTH', message: 'المفتاح غلط أو متوقف. افتح إعدادات الإضافة وتأكد من مفتاح Groq.', detail: detail };
  }
  if (status === 404) {
    return { ok: false, code: 'MODEL', message: 'اسم الموديل مش موجود عند Groq. افتح الإعدادات وراجع اسم الموديل.', detail: detail };
  }
  if (status === 429) {
    let wait = parseInt(retryAfter || '', 10);
    if (isNaN(wait) || wait < 1) wait = 20;
    return { ok: false, code: 'RATE', message: 'وصلت لحد الاستخدام المجاني دلوقتي. استنى حوالي ' + wait + ' ثانية وجرب تاني.', detail: detail };
  }
  if (status === 400 && /context|too large|token/i.test(detail)) {
    return { ok: false, code: 'TOO_LONG', message: 'الرسالة طويلة أكتر من اللازم. جرب على رسالة أقصر.', detail: detail };
  }
  return { ok: false, code: 'HTTP', message: 'Groq رفض الطلب (كود ' + status + '). جرب تاني بعد شوية.', detail: detail };
}

async function callGroq(key, payload) {
  const res = await fetch(API_BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, ok: res.ok, data: data, retryAfter: res.headers.get('retry-after') };
}

async function analyze(thread) {
  const s = await getSettings();
  if (!s.key) {
    return { ok: false, code: 'NO_KEY', message: 'مفيش مفتاح Groq محفوظ. افتح الإعدادات وحط المفتاح الأول.' };
  }
  const input = buildInput(thread);
  if (!input) {
    return { ok: false, code: 'EMPTY', message: 'مفيش نص في الرسالة المفتوحة. افتح رسالة فيها كلام وجرب تاني.' };
  }
  const payload = {
    model: s.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: input }
    ],
    temperature: 0.3,
    max_tokens: 1200,
    response_format: { type: 'json_object' }
  };

  let r;
  try {
    r = await callGroq(s.key, payload);
  } catch (e) {
    return { ok: false, code: 'NETWORK', message: 'مش قادر أوصل لـGroq. اتأكد من الإنترنت وجرب تاني.', detail: String(e && e.message || e) };
  }

  // لو الموديل مش بيدعم json_object، نعيد الطلب من غيره
  if (r.status === 400 && r.data && /response_format/i.test(JSON.stringify(r.data))) {
    const p2 = Object.assign({}, payload);
    delete p2.response_format;
    try { r = await callGroq(s.key, p2); } catch (e) { /* fall through */ }
  }

  if (!r || !r.ok) {
    if (!r) return { ok: false, code: 'NETWORK', message: 'مش قادر أوصل لـGroq. اتأكد من الإنترنت وجرب تاني.' };
    return httpError(r.status, r.data, r.retryAfter);
  }

  const content = r.data && r.data.choices && r.data.choices[0] && r.data.choices[0].message
    ? r.data.choices[0].message.content
    : '';
  const parsed = parseResult(content);
  if (!parsed) {
    return { ok: false, code: 'PARSE', message: 'الرد رجع بشكل مش مفهوم. جرب تاني.', raw: String(content || '').slice(0, 2000) };
  }
  return {
    ok: true,
    summary: parsed.summary,
    actions: parsed.actions,
    reply: parsed.reply,
    model: s.model,
    truncated: input.indexOf('اتشال للاختصار') !== -1
  };
}

async function testKey(key, model) {
  const k = String(key || '').trim();
  if (!k) return { ok: false, message: 'اكتب المفتاح الأول.' };
  const m = String(model || '').trim() || DEFAULT_MODEL;
  try {
    const res = await fetch(API_BASE + '/models', { headers: { 'Authorization': 'Bearer ' + k } });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: 'المفتاح مش مقبول. اتأكد إنك ناسخه كامل من Groq.' };
    }
    if (!res.ok) return { ok: false, message: 'Groq رفض الطلب (كود ' + res.status + ').' };
    const data = await res.json();
    const ids = (data && data.data ? data.data : []).map(function (x) { return x.id; });
    if (ids.length && ids.indexOf(m) === -1) {
      return { ok: true, message: 'المفتاح شغال، بس الموديل "' + m + '" مش في القائمة. المتاح: ' + ids.filter(function (id) { return /gpt-oss|qwen|llama/.test(id); }).join(', ') };
    }
    return { ok: true, message: 'المفتاح شغال والموديل متاح.' };
  } catch (e) {
    return { ok: false, message: 'مش قادر أوصل لـGroq. اتأكد من الإنترنت.' };
  }
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || !msg.type) return;
  if (msg.type === 'MAB_ANALYZE') {
    analyze(msg.thread)
      .then(sendResponse)
      .catch(function (e) { sendResponse({ ok: false, code: 'UNKNOWN', message: 'حصل خطأ غير متوقع: ' + String(e && e.message || e) }); });
    return true;
  }
  if (msg.type === 'MAB_TEST') {
    testKey(msg.key, msg.model).then(sendResponse).catch(function () { sendResponse({ ok: false, message: 'حصل خطأ في الاختبار.' }); });
    return true;
  }
  if (msg.type === 'MAB_STATUS') {
    getSettings().then(function (s) { sendResponse({ ok: true, hasKey: !!s.key, model: s.model }); });
    return true;
  }
  if (msg.type === 'MAB_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return true;
  }
});

chrome.action.onClicked.addListener(function () {
  chrome.runtime.openOptionsPage();
});
