/* Donations over Lightning. Loaded by the browser and exercised by Node tests.
 *
 * The page asks the Lightning address's LNURL-pay service for an invoice
 * (LUD-06 / LUD-16), shows it as a QR code, and waits for payment when the
 * service supports LUD-21 verify. No keys and no server of ours are involved:
 * the visitor's wallet pays the recipient's wallet directly. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Donate = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ADDRESS = 'bloomingloyal491508@getalby.com';
  const MIN_SATS = 1;
  const MAX_SATS = 1000000;
  const PRESETS = [21, 1000, 21000];
  // Alby answers a wallet it cannot reach only after about 15 seconds.
  const TIMEOUT_MS = 25000;

  // Whole sats only, as text typed by a person or a preset.
  function parseSats(value) {
    const text = String(value == null ? '' : value).replace(/[,\s_]/g, '');
    if (!/^\d{1,9}$/.test(text)) return { ok: false, error: `Enter a whole number of sats from ${MIN_SATS} to ${MAX_SATS.toLocaleString('en-US')}.` };
    const sats = Number(text);
    if (sats < MIN_SATS || sats > MAX_SATS) return { ok: false, error: `Enter a whole number of sats from ${MIN_SATS} to ${MAX_SATS.toLocaleString('en-US')}.` };
    return { ok: true, sats };
  }

  // The amount a BOLT11 invoice asks for, in millisatoshis, or null when the
  // invoice carries no amount or is not a mainnet invoice. Pure arithmetic on
  // the human-readable part: lnbc<digits><multiplier>1<data>.
  function invoiceMsats(invoice) {
    const match = String(invoice || '').trim().toLowerCase().match(/^lnbc(\d+)([munp]?)1[02-9ac-hj-np-z]/);
    if (!match) return null;
    const digits = BigInt(match[1]);
    // 1 BTC = 100,000,000,000 msat.
    const perUnit = { '': 100000000000n, m: 100000000n, u: 100000n, n: 100n, p: null }[match[2]];
    if (match[2] === 'p') return digits % 10n === 0n ? Number(digits / 10n) : null;
    return Number(digits * perUnit);
  }

  function lnurlUrl(address) {
    const [name, host] = String(address).split('@');
    return `https://${host}/.well-known/lnurlp/${encodeURIComponent(name)}`;
  }

  async function readJson(response) {
    try { return await response.json(); } catch { return null; }
  }

  // GET with a deadline. Resolves to parsed JSON (or null), rejects with a
  // message fit to show when the service is unreachable or too slow.
  async function getJson(doFetch, url) {
    const options = { headers: { Accept: 'application/json' } };
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) options.signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      return await readJson(await doFetch(url, options));
    } catch (error) {
      if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new Error('The recipient’s wallet took too long to answer. Try again in a minute, or use another way to support the project.');
      }
      throw new Error('Couldn’t reach the Lightning service. Check your connection and try again.');
    }
  }

  // Asks for an invoice. Returns { invoice, verifyUrl, sats, comment }.
  // Throws an Error with a message fit to show the visitor.
  async function createInvoice({ fetch: doFetch = globalThis.fetch, address = ADDRESS, sats, comment = '' }) {
    const amount = parseSats(sats);
    if (!amount.ok) throw new Error(amount.error);
    const msats = amount.sats * 1000;

    const params = await getJson(doFetch, lnurlUrl(address));
    if (!params || params.tag !== 'payRequest' || typeof params.callback !== 'string' || !/^https:\/\//i.test(params.callback)) {
      throw new Error('This Lightning address isn’t answering right now. Try again later or use another way to support the project.');
    }
    if (msats < Number(params.minSendable || 0) || msats > Number(params.maxSendable || Infinity)) {
      throw new Error('That amount is outside what this Lightning address accepts.');
    }

    const url = new URL(params.callback);
    url.searchParams.set('amount', String(msats));
    const allowed = Math.max(0, Number(params.commentAllowed || 0));
    const note = String(comment || '').trim().slice(0, allowed);
    if (note) url.searchParams.set('comment', note);

    const reply = await getJson(doFetch, url.toString());
    if (!reply || reply.status === 'ERROR' || reply.error === true || typeof reply.pr !== 'string') {
      const reason = String((reply && (reply.reason || reply.message)) || '').trim();
      throw new Error(`The recipient’s wallet couldn’t create an invoice${reason ? ` (${reason})` : ''}. Try again later or use another way to support the project.`);
    }
    // Never show an invoice that asks for a different amount than was chosen.
    const asked = invoiceMsats(reply.pr);
    if (asked !== null && asked !== msats) throw new Error('The invoice amount didn’t match what you chose, so it was discarded. Try again.');
    if (asked === null && !/^lnbc/i.test(reply.pr)) throw new Error('The service returned something that isn’t a Bitcoin Lightning invoice.');

    const verifyUrl = typeof reply.verify === 'string' && /^https:\/\//i.test(reply.verify) ? reply.verify : '';
    return { invoice: reply.pr.trim(), verifyUrl, sats: amount.sats, comment: note };
  }

  // LUD-21: { settled: true } once paid. Anything else means "not yet".
  async function isPaid({ fetch: doFetch = globalThis.fetch, verifyUrl }) {
    if (!verifyUrl) return false;
    try {
      const data = await readJson(await doFetch(verifyUrl, { headers: { Accept: 'application/json' } }));
      return Boolean(data && data.settled === true);
    } catch {
      return false;
    }
  }

  return { ADDRESS, MIN_SATS, MAX_SATS, PRESETS, parseSats, invoiceMsats, createInvoice, isPaid, lnurlUrl };
});
