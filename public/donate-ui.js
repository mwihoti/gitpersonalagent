/* The donate dialog: pick an amount, get a Lightning invoice, pay, see thanks.
 * Logic lives in donate.js; this file only wires it to the page. */
(function () {
  const D = window.Donate;
  const dialog = document.getElementById('donate-dialog');
  if (!D || !dialog) return;
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n).toLocaleString('en-US');
  const POLL_MS = 3000;
  const GIVE_UP_MS = 15 * 60 * 1000;
  let sats = null;
  let session = 0;
  let timer = null;

  function stopPolling() { session += 1; clearTimeout(timer); timer = null; }
  function show(step) {
    for (const name of ['amount', 'invoice', 'thanks']) $(`donate-${name}`).classList.toggle('hidden', name !== step);
  }
  function setError(text) { $('donate-error').textContent = text || ''; }

  function pick(value) {
    sats = value;
    for (const button of $('donate-presets').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.sats) === value));
    }
  }

  function reset() {
    stopPolling();
    pick(null);
    $('donate-custom').value = '';
    $('donate-message').value = '';
    $('donate-count').textContent = `0/${$('donate-message').maxLength}`;
    setError('');
    $('donate-submit').disabled = false;
    $('donate-submit').textContent = 'Get invoice';
    show('amount');
  }

  function open() { reset(); if (!dialog.open) dialog.showModal(); }

  function drawQr(invoice) {
    const target = $('donate-qr');
    try {
      const qr = window.qrcode(0, 'L');
      qr.addData(invoice.toUpperCase());
      qr.make();
      target.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 3, scalable: true, alt: 'Lightning invoice QR code' });
    } catch { target.textContent = 'QR code unavailable. Copy the invoice instead.'; }
  }

  function thank(amount) {
    stopPolling();
    $('donate-thanks-text').textContent = `${fmt(amount)} sats received. Thank you, it keeps the scans running. ⚡`;
    show('thanks');
  }

  function watch(result) {
    const mine = session;
    const started = Date.now();
    const tick = async () => {
      if (mine !== session) return;
      if (await D.isPaid({ verifyUrl: result.verifyUrl })) { if (mine === session) thank(result.sats); return; }
      if (mine !== session) return;
      if (Date.now() - started > GIVE_UP_MS) { $('donate-status').textContent = 'This invoice has probably expired. Go back to create a new one.'; return; }
      timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
  }

  async function submit(event) {
    event.preventDefault();
    const typed = $('donate-custom').value.trim();
    const chosen = typed ? D.parseSats(typed) : sats ? { ok: true, sats } : { ok: false, error: 'Pick an amount or type your own.' };
    if (!chosen.ok) { setError(chosen.error); return; }
    setError('');
    const button = $('donate-submit');
    button.disabled = true;
    button.textContent = 'Creating invoice…';
    try {
      const result = await D.createInvoice({ sats: chosen.sats, comment: $('donate-message').value });
      $('donate-summary').textContent = `${fmt(result.sats)} sats`;
      $('donate-pr').value = result.invoice;
      $('donate-wallet').href = `lightning:${result.invoice}`;
      drawQr(result.invoice);
      $('donate-status').textContent = result.verifyUrl ? 'Waiting for your payment…' : 'Pay from your wallet, then press “I’ve paid”.';
      $('donate-paid').classList.toggle('hidden', Boolean(result.verifyUrl));
      $('donate-paid').onclick = () => thank(result.sats);
      show('invoice');
      if (result.verifyUrl) watch(result);
    } catch (error) {
      setError(error.message);
    } finally {
      button.disabled = false;
      button.textContent = 'Get invoice';
    }
  }

  async function copy(text, label) {
    try { await navigator.clipboard.writeText(text); $('donate-note').textContent = `${label} copied.`; }
    catch { $('donate-note').textContent = 'Couldn’t copy automatically: select the text and copy it.'; }
  }

  $('donate-presets').addEventListener('click', event => {
    const button = event.target.closest('button[data-sats]');
    if (!button) return;
    $('donate-custom').value = '';
    pick(Number(button.dataset.sats));
    setError('');
  });
  $('donate-custom').addEventListener('input', () => { if ($('donate-custom').value) pick(null); });
  $('donate-message').addEventListener('input', event => { $('donate-count').textContent = `${event.target.value.length}/${event.target.maxLength}`; });
  $('donate-form').addEventListener('submit', submit);
  $('donate-back').addEventListener('click', () => { stopPolling(); show('amount'); });
  $('donate-copy-invoice').addEventListener('click', () => copy($('donate-pr').value, 'Invoice'));
  $('donate-copy-address').addEventListener('click', () => copy(D.ADDRESS, 'Lightning address'));
  $('donate-done').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', stopPolling);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-donate]')) { event.preventDefault(); open(); }
  });

  // A link to /#donate (from the guide, a post, the README) opens the dialog.
  function fromHash() {
    if (location.hash !== '#donate') return false;
    history.replaceState(null, '', location.pathname + '#queue');
    return true;
  }
  if (fromHash()) window.addEventListener('load', open, { once: true });
  window.addEventListener('hashchange', () => { if (fromHash()) open(); });
})();
