// PS009 v2 ceremony — ROUND 1: build the Update Transaction (UT), NO broadcast.
// Usage: node scripts-ops/ps009v2-ceremony-round1.mjs <wallet-name> [utxid-out-file]
// Prints {utTxid, utHex, opReturnJson}. Broadcast separately (wallet.broadcast).
// The UT spends one P2PKH UTXO from the named wallet (largest BCH UTXO).
import ps009v2 from '../lib/ps009v2/index.js'
import Wallet from 'minimal-slp-wallet'
import bitcore from '@chris.troutner/bitcore-lib-cash'
import { readFileSync, writeFileSync } from 'node:fs'

const WALLET_DIR = process.env.WALLET_DIR || '/home/sam/work/repos/psf-bch-wallet/.wallets'
const ceremony = JSON.parse(readFileSync(new URL('./ps009v2-ceremony.json', import.meta.url), 'utf8'))
const walletName = process.argv[2] || 'sam-ops'
const outFile = process.argv[3]

const doc = JSON.parse(readFileSync(`${WALLET_DIR}/${walletName}.json`, 'utf8'))
const wallet = new Wallet(doc.wallet.mnemonic, { interface: 'rest-api', restURL: 'https://bch.fullstack.cash/v6/' })
await wallet.walletInfoPromise
const info = wallet.walletInfo
const wif = info.privateKey
if (!wif) throw new Error(`wallet '${walletName}' exposes no privateKey WIF`)
const address = info.cashAddress
const scriptHex = bitcore.Script(bitcore.Address.fromString(address)).toHex()

const data = await wallet.getUtxos()
const bchUtxos = (data.bchUtxos || []).filter(u => !u.isSlp && u.value > 0)
if (bchUtxos.length === 0) throw new Error(`wallet '${walletName}' has no BCH UTXOs`)
const u = bchUtxos.reduce((a, b) => (b.value > a.value ? b : a))
console.error(`UT input: ${u.txid}:${u.vout ?? u.tx_pos} (${u.value} sats) from ${address}`)

const update = ps009v2.buildUpdateTransaction({
  cid: ceremony.ceremony.cid,
  endorses: ceremony.ceremony.endorses,
  ts: Date.now(),
  inputs: [{ txId: u.txid, outputIndex: u.vout ?? u.tx_pos, satoshis: u.value, script: scriptHex, address }],
  privKeys: [wif],
  changeAddress: address,
  fee: ceremony.ceremony.feeSats
})
if (!update.signed) throw new Error('UT unexpectedly not fully signed (P2PKH path must sign)')
console.error(`UT built: txid ${update.txid} — NOT BROADCAST`)
const out = { utTxid: update.txid, utHex: update.hex, opReturnJson: update.record.json }
console.log(JSON.stringify(out, null, 2))
if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n')
