// Access through the threelabx genesis NFT. A person whose verified wallet holds at least one genesis NFT gets
// in, next to the Discord member role. The holding is read straight from the chain with a JSON-RPC eth_call,
// so the site needs no indexer or API key. Nothing is set by default: the contract, the chain and the RPC URL
// come from the environment, and the check stays off until all of them are set.
//
// - ERC-721: balanceOf(address) > 0.
// - ERC-1155: set GENESIS_NFT_TOKEN_ID; then balanceOf(address, tokenId) > 0.
import { validAddress } from './wallet.mjs';

const BALANCE_OF_721 = '0x70a08231'; // balanceOf(address)
const BALANCE_OF_1155 = '0x00fdd58e'; // balanceOf(address,uint256)
const word = hex => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');

// Reads the settings from the environment. Returns null when the check is off, and throws when only part of it is set.
export function genesisConfig(env = {}) {
  const contract = (env.GENESIS_NFT_CONTRACT || '').trim(), rpcUrl = (env.GENESIS_NFT_RPC_URL || '').trim();
  const chainId = (env.GENESIS_NFT_CHAIN_ID || '').trim(), tokenId = (env.GENESIS_NFT_TOKEN_ID || '').trim();
  const name = (env.GENESIS_NFT_NAME || '').trim();
  if (!contract && !rpcUrl && !chainId && !tokenId) return null;
  return checkConfig({ contract, rpcUrl, chainId, tokenId, name });
}

export function checkConfig({ contract, rpcUrl, chainId, tokenId = '', name = '' }) {
  if (!validAddress(contract)) throw new Error('GENESIS_NFT_CONTRACT must be the 0x address of the genesis NFT contract');
  let url; try { url = new URL(rpcUrl); } catch { throw new Error('GENESIS_NFT_RPC_URL must be an https URL of a JSON-RPC endpoint for the chain the NFT is on'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('GENESIS_NFT_RPC_URL must be an https URL without a user name or password');
  if (!/^[1-9]\d{0,15}$/.test(String(chainId))) throw new Error('GENESIS_NFT_CHAIN_ID must be the chain ID as a number (for example 1 for Ethereum)');
  if (tokenId && !/^\d{1,78}$/.test(tokenId)) throw new Error('GENESIS_NFT_TOKEN_ID must be a whole number (only for ERC-1155 contracts)');
  if (name.length > 60) throw new Error('GENESIS_NFT_NAME must be 60 characters or fewer');
  return { contract: contract.toLowerCase(), rpcUrl, chainId: Number(chainId), tokenId, name: name || 'threelabx genesis NFT' };
}

// The calldata for the balance check of one wallet.
export function balanceCall(config, wallet) {
  if (!validAddress(wallet)) throw new Error('invalid wallet');
  return config.tokenId ? BALANCE_OF_1155 + word(wallet) + word(BigInt(config.tokenId).toString(16)) : BALANCE_OF_721 + word(wallet);
}

// Returns a checker: holds(wallet) resolves to true or false, and throws when the chain cannot be read
// (RPC down, wrong chain, or an answer that is not a number). Callers must treat a throw as "unknown", not "no".
export function genesisChecker(config, fetcher = fetch, { timeoutMs = 8000 } = {}) {
  let chainChecked = false;
  const rpc = async (method, params) => {
    const response = await fetcher(config.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Genesis NFT RPC failed: HTTP ${response.status}`);
    const reply = await response.json();
    if (reply?.error || typeof reply?.result !== 'string' || !/^0x[0-9a-fA-F]*$/.test(reply.result)) throw new Error(`Genesis NFT RPC ${method} gave no usable result`);
    return reply.result;
  };
  return {
    config,
    async holds(wallet) {
      if (!chainChecked) {
        const id = Number(BigInt(await rpc('eth_chainId', [])));
        if (id !== config.chainId) throw new Error(`Genesis NFT RPC is on chain ${id}, but GENESIS_NFT_CHAIN_ID is ${config.chainId}`);
        chainChecked = true;
      }
      const result = await rpc('eth_call', [{ to: config.contract, data: balanceCall(config, wallet) }, 'latest']);
      // An address with no contract answers "0x"; that is a setup mistake, not an empty wallet.
      if (result === '0x') throw new Error('Genesis NFT contract returned nothing. Check GENESIS_NFT_CONTRACT and GENESIS_NFT_CHAIN_ID.');
      return BigInt(result) > 0n;
    },
  };
}
