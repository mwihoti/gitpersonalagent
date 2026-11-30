'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../public/donate');

// Only the human-readable part of an invoice matters here; the BOLT11 spec's
// own examples show the shapes.
const INVOICE_250K = 'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4j';
const invoiceFor = sats => `lnbc${sats * 10}n1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzq`;

test('amounts must be whole sats from 1 to 1,000,000, typed any common way', () => {
  assert.deepEqual(D.parseSats('21'), { ok: true, sats: 21 });
  assert.deepEqual(D.parseSats(' 21,000 '), { ok: true, sats: 21000 });
  assert.deepEqual(D.parseSats(1000000), { ok: true, sats: 1000000 });
  for (const bad of ['', '0', '-5', '1.5', '1e3', 'abc', '1000001', '0x10', '99999999999', null, undefined]) {
    const result = D.parseSats(bad);
    assert.equal(result.ok, false, `${bad}`);
    assert.match(result.error, /whole number of sats from 1 to 1,000,000/);
  }
});

test('invoice amounts are read from the human-readable part, in millisatoshis', () => {
  assert.equal(D.invoiceMsats(INVOICE_250K), 250000000);             // 2500 micro-BTC
  assert.equal(D.invoiceMsats('lnbc20m1pvjluez'), 2000000000);       // 20 milli-BTC
  assert.equal(D.invoiceMsats('lnbc1pvjluezpp5qq'), null);           // no amount
  assert.equal(D.invoiceMsats('lnbc21000n1pvjluez'), 2100000);       // 21000 nano-BTC = 2,100 sats
  assert.equal(D.invoiceMsats('lnbc2500000p1pvjluez'), 250000);      // pico: 10 per msat
  assert.equal(D.invoiceMsats('lnbc2500001p1pvjluez'), null);        // sub-msat amounts are invalid
  assert.equal(D.invoiceMsats('lntb2500u1pvjluez'), null);           // testnet
  assert.equal(D.invoiceMsats('nonsense'), null);
  assert.equal(D.invoiceMsats(''), null);
});

// A fake LNURL-pay service. `behaviour` shapes the invoice reply.
function service(behaviour = {}) {
  const calls = [];
  const params = {
    tag: 'payRequest', callback: 'https://pay.example/cb', minSendable: 1000, maxSendable: 10000000000,
    commentAllowed: 20, ...behaviour.params,
  };
  const fetch = async url => {
    calls.push(String(url));
    if (behaviour.offline) throw new TypeError('Failed to fetch');
    if (String(url).startsWith('https://getalby.com/.well-known/lnurlp/')) return { json: async () => params };
    const sats = Number(new URL(url).searchParams.get('amount')) / 1000;
    if (behaviour.reply) return { json: async () => behaviour.reply(sats) };
    return { json: async () => ({ pr: invoiceFor(sats), verify: 'https://pay.example/verify/abc' }) };
  };
  return { fetch, calls };
}

test('creates an invoice for the chosen amount and carries the message', async () => {
  const { fetch, calls } = service();
  const result = await D.createInvoice({ fetch, sats: 1000, comment: '  Great tool!  ' });
  assert.equal(result.sats, 1000);
  assert.equal(result.invoice, invoiceFor(1000));
  assert.equal(result.verifyUrl, 'https://pay.example/verify/abc');
  assert.equal(result.comment, 'Great tool!');
  assert.equal(calls[0], 'https://getalby.com/.well-known/lnurlp/bloomingloyal491508');
  const callback = new URL(calls[1]);
  assert.equal(callback.searchParams.get('amount'), '1000000');
  assert.equal(callback.searchParams.get('comment'), 'Great tool!');
});

test('the message is cut to what the service allows, and left out when empty or not allowed', async () => {
  const long = service();
  assert.equal((await D.createInvoice({ fetch: long.fetch, sats: 21, comment: 'x'.repeat(50) })).comment.length, 20);
  const none = service({ params: { commentAllowed: 0 } });
  await D.createInvoice({ fetch: none.fetch, sats: 21, comment: 'hello' });
  assert.equal(new URL(none.calls[1]).searchParams.has('comment'), false);
  const blank = service();
  await D.createInvoice({ fetch: blank.fetch, sats: 21, comment: '   ' });
  assert.equal(new URL(blank.calls[1]).searchParams.has('comment'), false);
});

test('Alby’s “Recipient wallet error” becomes a readable message, not a crash', async () => {
  const { fetch } = service({ reply: () => ({ error: true, message: 'Recipient wallet error. Please contact the recipient.' }) });
  await assert.rejects(D.createInvoice({ fetch, sats: 21 }), /recipient’s wallet couldn’t create an invoice \(Recipient wallet error/);
  const lud06 = service({ reply: () => ({ status: 'ERROR', reason: 'amount too low' }) });
  await assert.rejects(D.createInvoice({ fetch: lud06.fetch, sats: 21 }), /amount too low/);
});

test('an invoice for a different amount, a non-invoice, or a bad service is refused', async () => {
  const wrongAmount = service({ reply: () => ({ pr: invoiceFor(999999) }) });
  await assert.rejects(D.createInvoice({ fetch: wrongAmount.fetch, sats: 21 }), /didn’t match what you chose/);

  const notInvoice = service({ reply: () => ({ pr: 'send me your seed phrase' }) });
  await assert.rejects(D.createInvoice({ fetch: notInvoice.fetch, sats: 21 }), /isn’t a Bitcoin Lightning invoice/);

  const testnet = service({ reply: () => ({ pr: 'lntb210n1pvjluez' }) });
  await assert.rejects(D.createInvoice({ fetch: testnet.fetch, sats: 21 }), /isn’t a Bitcoin Lightning invoice/);

  const notPayRequest = service({ params: { tag: 'withdrawRequest' } });
  await assert.rejects(D.createInvoice({ fetch: notPayRequest.fetch, sats: 21 }), /isn’t answering/);

  const insecure = service({ params: { callback: 'http://pay.example/cb' } });
  await assert.rejects(D.createInvoice({ fetch: insecure.fetch, sats: 21 }), /isn’t answering/);

  const slow = { fetch: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } };
  await assert.rejects(D.createInvoice({ fetch: slow.fetch, sats: 21 }), /took too long to answer/);

  const offline = service({ offline: true });
  await assert.rejects(D.createInvoice({ fetch: offline.fetch, sats: 21 }), /Couldn’t reach the Lightning service/);
});

test('amounts outside the service’s limits are refused before any invoice request', async () => {
  const { fetch, calls } = service({ params: { minSendable: 5000000 } });
  await assert.rejects(D.createInvoice({ fetch, sats: 21 }), /outside what this Lightning address accepts/);
  assert.equal(calls.length, 1);
  await assert.rejects(D.createInvoice({ fetch, sats: 0 }), /whole number of sats/);
});

test('a verify link that is not https is ignored, and payment status follows LUD-21', async () => {
  const odd = service({ reply: sats => ({ pr: invoiceFor(sats), verify: 'http://pay.example/v' }) });
  assert.equal((await D.createInvoice({ fetch: odd.fetch, sats: 21 })).verifyUrl, '');

  const paid = async () => ({ json: async () => ({ settled: true }) });
  const unpaid = async () => ({ json: async () => ({ settled: false }) });
  const broken = async () => { throw new Error('down'); };
  assert.equal(await D.isPaid({ fetch: paid, verifyUrl: 'https://pay.example/v' }), true);
  assert.equal(await D.isPaid({ fetch: unpaid, verifyUrl: 'https://pay.example/v' }), false);
  assert.equal(await D.isPaid({ fetch: broken, verifyUrl: 'https://pay.example/v' }), false);
  assert.equal(await D.isPaid({ fetch: paid, verifyUrl: '' }), false);
});
