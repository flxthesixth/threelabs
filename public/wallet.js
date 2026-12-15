// Wallet page helper. Uses the wallet that the browser injects (window.ethereum): MetaMask, Rabby, OKX and others,
// or a wallet app's own browser on a phone. Without one, the page still works by pasting a signature.
(() => {
  const eth = window.ethereum;
  const status = document.getElementById('wallet-status');
  const say = text => { if (status) status.textContent = text; };
  for (const el of document.querySelectorAll('[data-needs-wallet]')) el.hidden = !eth;
  if (!eth) { say('No browser wallet found. On a phone, open this page in your wallet app\'s browser, or paste a signature below.'); return; }
  const connect = document.getElementById('connect-wallet');
  connect?.addEventListener('click', async () => {
    try {
      const [address] = await eth.request({ method: 'eth_requestAccounts' });
      document.getElementById('address').value = address;
      connect.form.requestSubmit();
    } catch (e) { say(`Wallet did not connect: ${e?.message || e}`); }
  });
  const sign = document.getElementById('sign-message');
  sign?.addEventListener('click', async () => {
    try {
      const message = document.getElementById('message').textContent;
      const hex = '0x' + [...new TextEncoder().encode(message)].map(b => b.toString(16).padStart(2, '0')).join('');
      const signature = await eth.request({ method: 'personal_sign', params: [hex, sign.dataset.address] });
      document.getElementById('signature').value = signature;
      sign.form.requestSubmit();
    } catch (e) { say(`Signing was cancelled or failed: ${e?.message || e}`); }
  });
})();
