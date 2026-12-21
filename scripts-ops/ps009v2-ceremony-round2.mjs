// PS009 v2 ceremony — ROUND 2: build/sign the Approval Transaction (AT).
// Mode 'partial' (default): sign with the named wallet's key (council member), print
//   partial hex + provisional txid — hand to the next operator.
// Mode 'complete': take a partial-AT hex FILE + the co-signer wallet, run
//   addCouncilSignatures, print complete hex + FINAL txid — then broadcast.
// Usage:
//   node scripts-ops/ps009v2-ceremony-round2.mjs partial <utxid> <wallet-name> [out-file]
//   node scripts-ops/ps009v2-ceremony-round2.mjs complete <partial-hex-file> <wallet-name> [out-file]
import ps009v2 from '../lib/ps009v2/index.js'
import Wallet from 'minimal-slp-wallet'
import { readFileSync, writeFileSync } from 'node:fs'

const WALLET_DIR = process.env.WALLET_DIR || '/home/sam/work/repos/psf-bch-wallet/.wallets'
const ceremony = JSON.parse(readFileSync(new URL('./ps009v2-ceremony.json', import.meta.url), 'utf8'))

// Council: always RE-DERIVE from the pubkeys (single source of truth) and assert it
// matches the constants file. The derived object carries publicKeys/requiredSignatures
// needed by the transaction builder; a bare constants object would make tx.from() fall
// back to the base Input class for the P2SH UTXO (abstract clearSignatures throw).
const council = ps009v2.deriveCouncilAddress({
  pubkeys: ceremony.council.pubkeys,
  requiredSignatures: ceremony.council.requiredSignatures
})
if (council.address !== ceremony.council.address || council.scriptHex !== ceremony.council.scriptHex) {
  throw new Error(`derived council ${council.address} does not match constants ${ceremony.council.address} — fix ps009v2-ceremony.json`)
}

const mode = process.argv[2]
if (!['partial', 'complete'].includes(mode)) {
  console.error('usage: ps009v2-ceremony-round2.mjs partial <utxid> <wallet-name> [out] | complete <partial-hex-file> <wallet-name> [out]')
  process.exit(1)
}

function loadWallet (walletName) {
  // Accept either a wallet-file name (mnemonic JSON in WALLET_DIR) or a raw 52-char WIF
  // passed directly on the command line (ephemeral — never stored).
  if (/^[KL][1-9A-HJ-NP-Za-km-z]{51}$/.test(walletName)) {
    return Promise.resolve({ wif: walletName, address: null })
  }
  const doc = JSON.parse(readFileSync(`${WALLET_DIR}/${walletName}.json`, 'utf8'))
  // Pass the wallet's recorded hdPath when present — the minimal-slp-wallet default
  // derivation may NOT match the stored key (devops/ops2 hit exactly this: default path
  // derived a non-council pubkey; the council-member guard rejected it pre-sign).
  const advanced = doc.wallet.hdPath ? { hdPath: doc.wallet.hdPath } : {}
  const wallet = new Wallet(doc.wallet.mnemonic, { interface: 'rest-api', restURL: 'https://bch.fullstack.cash/v6/', ...advanced })
  return wallet.walletInfoPromise.then(() => {
    const wif = wallet.walletInfo.privateKey
    if (!wif) throw new Error(`wallet '${walletName}' exposes no privateKey WIF`)
    return { wif, address: wallet.walletInfo.cashAddress }
  })
}

const utxo = { txid: ceremony.ceremony.councilUtxo.txid, vout: ceremony.ceremony.councilUtxo.vout, satoshis: ceremony.ceremony.councilUtxo.satoshis }

if (mode === 'partial') {
  const utxid = process.argv[3]
  if (!/^[0-9a-fA-F]{64}$/.test(utxid || '')) throw new Error('partial mode needs the UT txid (64 hex)')
  const { wif } = await loadWallet(process.argv[4] || 'sam-ops')
  const approval = ps009v2.buildApprovalTransaction({
    utxid,
    utxos: [utxo],
    council,
    privKeys: [wif],
    referenceAddress: ceremony.ceremony.referenceAddress,
    fee: ceremony.ceremony.feeSats
  })
  console.error(`AT partial: sigs ${approval.signatures} (${approval.signers.length} signer) complete=${approval.complete} provisional txid ${approval.txid} — NOT BROADCAST`)
  const out = { atHex: approval.hex, provisionalTxid: approval.txid, signatures: approval.signatures, complete: approval.complete }
  console.log(JSON.stringify(out, null, 2))
  if (process.argv[5]) writeFileSync(process.argv[5], JSON.stringify(out, null, 2) + '\n')
} else {
  const partialHex = readFileSync(process.argv[3], 'utf8').trim()
  const { wif } = await loadWallet(process.argv[4])
  const round2 = ps009v2.addCouncilSignatures({
    hex: partialHex,
    council,
    utxos: [utxo],
    privKeys: [wif]
  })
  console.error(`AT complete: sigs ${round2.signatures ?? '(see out)'} complete=${round2.complete} FINAL txid ${round2.txid} — NOT BROADCAST`)
  const out = { atHex: round2.hex, finalTxid: round2.txid, complete: round2.complete }
  console.log(JSON.stringify(out, null, 2))
  if (process.argv[5]) writeFileSync(process.argv[5], JSON.stringify(out, null, 2) + '\n')
}
