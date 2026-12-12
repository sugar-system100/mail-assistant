const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const keyInput = document.getElementById('key');
const modelInput = document.getElementById('model');
const statusBox = document.getElementById('status');

function setStatus(kind, text) {
  statusBox.className = 'status ' + kind;
  statusBox.textContent = text;
}

chrome.storage.local.get({ groqKey: '', model: DEFAULT_MODEL }, function (s) {
  if (s.groqKey) keyInput.value = s.groqKey;
  modelInput.value = s.model || DEFAULT_MODEL;
  if (s.groqKey) setStatus('info', 'المفتاح محفوظ بالفعل. لو حابب تغيّره اكتب الجديد واضغط حفظ.');
});

document.getElementById('save').addEventListener('click', function () {
  const key = keyInput.value.trim();
  const model = modelInput.value.trim() || DEFAULT_MODEL;
  if (!key) { setStatus('err', 'اكتب المفتاح الأول.'); return; }
  chrome.storage.local.set({ groqKey: key, model: model }, function () {
    setStatus('ok', 'اتحفظ. ارجع لـGmail وافتح رسالة واضغط زرار مساعد.');
  });
});

document.getElementById('test').addEventListener('click', function () {
  const key = keyInput.value.trim();
  const model = modelInput.value.trim() || DEFAULT_MODEL;
  if (!key) { setStatus('err', 'اكتب المفتاح الأول.'); return; }
  setStatus('info', 'بختبر...');
  chrome.runtime.sendMessage({ type: 'MAB_TEST', key: key, model: model }, function (res) {
    if (chrome.runtime.lastError || !res) { setStatus('err', 'مفيش رد من الإضافة. جرب تقفل الصفحة وتفتحها تاني.'); return; }
    setStatus(res.ok ? 'ok' : 'err', res.message || '');
  });
});
