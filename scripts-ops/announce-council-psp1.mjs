// PS010 / PS009 v2 council-signed PSP1 announcement tooling.
//
// Four subcommands:
//   announce-partial   build + sign a PSP1 announcement with one council key
//   announce-complete  add the second council signature, optional broadcast
//   approval-partial   build + sign an Approval Transaction (AT)
//   approval-complete  add the second council signature, optional broadcast
//
// The council is always re-derived from the pubkeys in ps009v2-ceremony.json
// (single source of truth) and asserted against its pinned address/script.
// Wallet keys can be a wallet-file name (in WALLET_DIR) or a raw 52-char WIF.
// WIFs and mnemonics are never printed.
import ps009v2 from '../lib/ps009v2/index.js'
import Wallet from 'minimal-slp-wallet'
import axios from 'axios'
import { readFileSync, writeFileSync } from 'node:fs'

const WALLET_DIR = process.env.WALLET_DIR || '/home/sam/work/repos/psf-bch-wallet/.wallets'
const FULCRUM_UTXOS_BASE = 'https://bch.fullstack.cash/v6/fulcrum/utxos/'
const BROADCAST_URL = 'https://bch.fullstack.cash/v6/full-node/rawtransactions/sendRawTransaction'
const DEFAULT_FEE = 1000
const MAX_FEE = 10000

const ceremony = JSON.parse(readFileSync(new URL('./ps009v2-ceremony.json', import.meta.url), 'utf8'))

class UsageError extends Error {}

function usage () {
  console.error(`usage:
  announce-council-psp1.mjs announce-partial <wallet> <fields.json> [out-file]
  announce-council-psp1.mjs announce-complete <partial-hex-file|--hex <hex>> <wallet> [out-file] [--broadcast] [--utxo txid:vout:satoshis]
  announce-council-psp1.mjs approval-partial <wallet> <announcementTxid> [out-file] --reference-address <addr> [--utxo txid:vout:satoshis] [--fee N]
  announce-council-psp1.mjs approval-complete <partial-json-file> <wallet> [out-file] [--broadcast]`)
}

// Council: always RE-DERIVE from the pinned pubkeys and assert the result
// matches the constants file. The derived object carries publicKeys and
// requiredSignatures, which the transaction builder needs for P2SH signing.
const council = ps009v2.deriveCouncilAddress({
  pubkeys: ceremony.council.pubkeys,
  requiredSignatures: 2
})
if (council.address !== ceremony.council.address || council.scriptHex !== ceremony.council.scriptHex) {
  throw new Error(`derived council ${council.address} does not match constants ${ceremony.council.address} — fix scripts-ops/ps009v2-ceremony.json`)
}

function parseFee (value, label) {
  if (typeof value === 'string') {
    if (!/^-?\d+$/.test(value.trim())) {
      throw new Error(`${label} must be an integer number of satoshis`)
    }
  }
  const fee = typeof value === 'string' ? Number(value.trim()) : value
  if (!Number.isInteger(fee)) throw new Error(`${label} must be an integer number of satoshis`)
  if (fee < 0) throw new Error(`${label} must be >= 0`)
  if (fee > MAX_FEE) throw new Error(`${label} must be <= ${MAX_FEE} (registry fee ceiling)`)
  return fee
}

function normalizeUtxoObject (raw, label) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${label} must be an object with txid, vout, satoshis`)
  }
  const txid = raw.txid !== undefined ? raw.txid : raw.tx_hash
  const vout = raw.vout !== undefined ? raw.vout : raw.tx_pos
  const satoshis = raw.satoshis !== undefined ? raw.satoshis : raw.value

  if (typeof txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(txid)) {
    throw new Error(`${label} txid must be 64 hex characters`)
  }
  if (!Number.isInteger(vout) || vout < 0) {
    throw new Error(`${label} vout must be a non-negative integer`)
  }
  if (!Number.isInteger(satoshis) || satoshis <= 0) {
    throw new Error(`${label} satoshis must be a positive integer`)
  }
  if (raw.script && raw.script.toLowerCase() !== council.scriptHex.toLowerCase()) {
    throw new Error(`${label} script does not match the council P2SH script ${council.scriptHex}`)
  }
  return { txid: txid.toLowerCase(), vout, satoshis }
}

function parseUtxoSpec (spec) {
  if (typeof spec !== 'string') {
    throw new Error('utxo must be txid:vout:satoshis')
  }
  const match = /^([0-9a-fA-F]{64}):(\d+):(\d+)$/.exec(spec.trim())
  if (!match) {
    throw new Error(`invalid utxo '${spec}': expected txid:vout:satoshis`)
  }
  return normalizeUtxoObject({
    txid: match[1],
    vout: Number(match[2]),
    satoshis: Number(match[3])
  }, 'utxo')
}

function enrichUtxo (utxo) {
  return {
    txid: utxo.txid,
    vout: utxo.vout,
    satoshis: utxo.satoshis,
    script: council.scriptHex,
    address: council.address
  }
}

function publicUtxo (utxo) {
  return { txid: utxo.txid, vout: utxo.vout, satoshis: utxo.satoshis }
}

function isTokenBearing (entry) {
  for (const key of Object.keys(entry)) {
    if (/token|slp|nft|qty/i.test(key)) {
      const value = entry[key]
      if (value !== undefined && value !== null && value !== false && value !== '') {
        return true
      }
    }
  }
  if (typeof entry.type === 'string' && /token|slp/i.test(entry.type)) return true
  return false
}

async function fetchCouncilUtxos () {
  const url = FULCRUM_UTXOS_BASE + council.address
  let data
  try {
    const response = await axios.get(url, {
      headers: { Accept: 'application/json' },
      timeout: 30000
    })
    data = response.data
  } catch (err) {
    const body = err.response && err.response.data
    const detail = body ? (body.error || body.message || JSON.stringify(body)) : err.message
    throw new Error(`failed to fetch council UTXOs from ${url}: ${detail}`)
  }

  if (!data || data.success === false || !Array.isArray(data.utxos)) {
    throw new Error(`unexpected fulcrum utxos response: ${JSON.stringify(data).slice(0, 200)}`)
  }

  const utxos = []
  for (const entry of data.utxos) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('fulcrum utxos response contains a non-object entry')
    }
    if (isTokenBearing(entry)) {
      console.error(`rejected token-bearing council UTXO ${entry.tx_hash}:${entry.tx_pos}`)
      continue
    }
    utxos.push(normalizeUtxoObject(entry, 'fulcrum utxo'))
  }

  if (utxos.length === 0) {
    throw new Error(`no spendable BCH UTXOs at council address ${council.address}`)
  }
  return utxos
}

function pickLargestUtxo (utxos, excludeTxid) {
  const sorted = utxos.slice().sort((a, b) => b.satoshis - a.satoshis)
  if (excludeTxid) {
    const excluded = excludeTxid.toLowerCase()
    const preferred = sorted.find(utxo => utxo.txid !== excluded)
    if (preferred) return preferred
  }
  return sorted[0]
}

async function loadWallet (walletName) {
  // Accept either a wallet-file name (mnemonic JSON in WALLET_DIR) or a raw
  // 52-char WIF passed directly on the command line (ephemeral, never stored).
  if (/^[KL][1-9A-HJ-NP-Za-km-z]{51}$/.test(walletName)) {
    return Promise.resolve({ wif: walletName, address: null })
  }

  let doc
  try {
    doc = JSON.parse(readFileSync(`${WALLET_DIR}/${walletName}.json`, 'utf8'))
  } catch (err) {
    throw new Error(`could not load wallet '${walletName}' from ${WALLET_DIR}: ${err.message}`)
  }

  // Pass the wallet's recorded hdPath when present — the minimal-slp-wallet
  // default derivation may not match the stored key.
  const advanced = doc.wallet && doc.wallet.hdPath ? { hdPath: doc.wallet.hdPath } : {}
  const wallet = new Wallet(doc.wallet.mnemonic, {
    interface: 'rest-api',
    restURL: 'https://bch.fullstack.cash/v6/',
    ...advanced
  })
  await wallet.walletInfoPromise

  const wif = wallet.walletInfo.privateKey
  if (!wif) throw new Error(`wallet '${walletName}' exposes no privateKey WIF`)
  return { wif, address: wallet.walletInfo.cashAddress }
}

function scanArgs (args, valueFlags) {
  const flags = {}
  const positionals = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--broadcast') {
      flags.broadcast = true
      continue
    }
    if (valueFlags.includes(arg)) {
      if (i + 1 >= args.length) throw new UsageError(`missing value for ${arg}`)
      flags[arg] = args[i + 1]
      i++
      continue
    }
    if (arg.startsWith('--')) {
      throw new UsageError(`unknown option ${arg}`)
    }
    positionals.push(arg)
  }
  return { flags, positionals }
}

async function broadcastTransaction (hex, expectedTxid) {
  let data
  try {
    const response = await axios.post(BROADCAST_URL, { hexes: [hex] }, {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      timeout: 60000
    })
    data = response.data
  } catch (err) {
    const body = err.response && err.response.data
    const detail = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : err.message
    throw new Error(`broadcast failed: ${detail}`)
  }

  let returned = null
  if (Array.isArray(data)) {
    returned = data[0]
  } else if (typeof data === 'string') {
    returned = data
  } else if (data && typeof data === 'object') {
    if (typeof data.txid === 'string') returned = data.txid
    else if (typeof data.result === 'string') returned = data.result
    else if (Array.isArray(data.result)) returned = data.result[0]
    else if (typeof data.error === 'string') throw new Error(`broadcast failed: ${data.error}`)
  }

  if (typeof returned !== 'string' || !/^[0-9a-fA-F]{64}$/.test(returned.trim())) {
    throw new Error(`unexpected broadcast response: ${JSON.stringify(data).slice(0, 200)}`)
  }
  returned = returned.trim().toLowerCase()

  if (returned !== expectedTxid.toLowerCase()) {
    throw new Error(`broadcast txid mismatch: node returned ${returned}, local txid ${expectedTxid}`)
  }
  return returned
}

async function completeTransaction (inObj) {
  const { mode, hex, utxo, walletName, outFile, broadcast } = inObj
  const { wif } = await loadWallet(walletName)
  const result = ps009v2.addCouncilSignatures({
    hex,
    council,
    utxos: [enrichUtxo(utxo)],
    privKeys: [wif]
  })

  const out = {
    mode,
    hex: result.hex,
    txid: result.txid,
    complete: result.complete,
    signatures: result.signatures
  }

  if (broadcast) {
    if (!result.complete) {
      throw new Error('refusing to broadcast: transaction is not complete (insufficient council signatures)')
    }
    out.broadcastTxid = await broadcastTransaction(result.hex, result.txid)
  }

  console.log(JSON.stringify(out, null, 2))
  if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n')
  return out
}

function readPartialJson (file) {
  const text = readFileSync(file, 'utf8')
  let doc
  try {
    doc = JSON.parse(text)
  } catch (err) {
    throw new Error(`partial file ${file} is not valid JSON: ${err.message}`)
  }
  if (!doc || typeof doc !== 'object' || typeof doc.hex !== 'string') {
    throw new Error(`partial file ${file} is missing the transaction hex`)
  }
  return doc
}

async function announcePartial (args) {
  const { flags, positionals } = scanArgs(args, [])
  if (positionals.length < 2 || positionals.length > 3) {
    throw new UsageError('announce-partial requires <wallet> <fields.json> [out-file]')
  }
  if (flags.broadcast) throw new UsageError('announce-partial never broadcasts')
  const walletName = positionals[0]
  const fieldsFile = positionals[1]
  const outFile = positionals[2]

  let fields
  try {
    fields = JSON.parse(readFileSync(fieldsFile, 'utf8'))
  } catch (err) {
    throw new Error(`could not read fields file ${fieldsFile}: ${err.message}`)
  }
  if (!fields || typeof fields !== 'object') {
    throw new Error('fields.json must contain a JSON object')
  }
  if (!fields.poolCashAddr || fields.satsPerMb === undefined || fields.validFromHeight === undefined || !fields.prevRegistryTxid) {
    throw new Error('fields.json requires poolCashAddr, satsPerMb, validFromHeight and prevRegistryTxid')
  }

  const fee = parseFee(fields.fee === undefined ? DEFAULT_FEE : fields.fee, 'fee')

  let utxo
  if (fields.councilUtxo) {
    utxo = normalizeUtxoObject(fields.councilUtxo, 'councilUtxo')
  } else {
    const utxos = await fetchCouncilUtxos()
    utxo = pickLargestUtxo(utxos)
    console.error(`selected council UTXO ${utxo.txid}:${utxo.vout} (${utxo.satoshis} sats)`)
  }

  const { wif } = await loadWallet(walletName)
  const built = ps009v2.buildUpdateTransaction({
    poolCashAddr: fields.poolCashAddr,
    satsPerMb: fields.satsPerMb,
    validFromHeight: fields.validFromHeight,
    prevRegistryTxid: fields.prevRegistryTxid,
    inputs: [enrichUtxo(utxo)],
    council,
    privKeys: [wif],
    changeAddress: council.address,
    fee
  })

  const signatures = ps009v2.countMultisigSignatures(built.tx.inputs[0].script.toHex())
  const complete = Boolean(built.signed) && signatures >= council.requiredSignatures
  const record = ps009v2.parsePsP1Record(built.hex)

  const out = {
    mode: 'announce-partial',
    hex: built.hex,
    provisionalTxid: built.txid,
    signatures,
    complete,
    record,
    utxo: publicUtxo(utxo)
  }
  console.log(JSON.stringify(out, null, 2))
  if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n')
}

async function announceComplete (args) {
  const { flags, positionals } = scanArgs(args, ['--hex', '--utxo'])
  const hexFlag = flags['--hex']
  let source = null
  let walletName
  let outFile

  if (hexFlag !== undefined) {
    if (positionals.length < 1 || positionals.length > 2) {
      throw new UsageError('announce-complete --hex requires <hex> <wallet> [out-file]')
    }
    walletName = positionals[0]
    outFile = positionals[1]
  } else {
    if (positionals.length < 2 || positionals.length > 3) {
      throw new UsageError('announce-complete requires <partial-hex-file> <wallet> [out-file]')
    }
    source = positionals[0]
    walletName = positionals[1]
    outFile = positionals[2]
  }

  let partialHex
  let partialUtxo

  if (hexFlag !== undefined) {
    if (!/^[0-9a-fA-F]+$/.test(hexFlag)) throw new Error('--hex must be a hex string')
    if (!flags['--utxo']) throw new Error('--utxo txid:vout:satoshis is required when using --hex')
    partialHex = hexFlag
    partialUtxo = parseUtxoSpec(flags['--utxo'])
  } else {
    const text = readFileSync(source, 'utf8').trim()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      parsed = null
    }
    if (parsed && typeof parsed === 'object' && typeof parsed.hex === 'string') {
      partialHex = parsed.hex
      if (flags['--utxo']) {
        partialUtxo = parseUtxoSpec(flags['--utxo'])
      } else if (parsed.utxo) {
        partialUtxo = normalizeUtxoObject(parsed.utxo, 'partial utxo')
      } else {
        throw new Error(`partial file ${source} has no utxo; pass --utxo txid:vout:satoshis`)
      }
    } else if (/^[0-9a-fA-F]+$/.test(text)) {
      if (!flags['--utxo']) {
        throw new Error('--utxo txid:vout:satoshis is required when passing raw hex')
      }
      partialHex = text
      partialUtxo = parseUtxoSpec(flags['--utxo'])
    } else {
      throw new Error(`could not read partial transaction from ${source}: expected JSON with hex+utxo or raw hex`)
    }
  }

  await completeTransaction({
    mode: 'announce-complete',
    hex: partialHex,
    utxo: partialUtxo,
    walletName,
    outFile,
    broadcast: Boolean(flags.broadcast)
  })
}

async function approvalPartial (args) {
  const { flags, positionals } = scanArgs(args, ['--utxo', '--fee', '--reference-address'])
  if (positionals.length < 2 || positionals.length > 3) {
    throw new UsageError('approval-partial requires <wallet> <announcementTxid> [out-file] --reference-address <addr>')
  }
  if (flags.broadcast) throw new UsageError('approval-partial never broadcasts')

  const referenceAddress = flags['--reference-address']
  if (!referenceAddress) {
    throw new UsageError('--reference-address is required for approval-partial')
  }

  const walletName = positionals[0]
  const announcementTxid = positionals[1]
  const outFile = positionals[2]
  if (!/^[0-9a-fA-F]{64}$/.test(announcementTxid)) {
    throw new Error('announcementTxid must be a 64-character hex txid')
  }

  const fee = parseFee(flags['--fee'] === undefined ? DEFAULT_FEE : flags['--fee'], 'fee')

  let utxo
  if (flags['--utxo']) {
    utxo = parseUtxoSpec(flags['--utxo'])
  } else {
    const utxos = await fetchCouncilUtxos()
    utxo = pickLargestUtxo(utxos, announcementTxid)
    console.error(`selected council UTXO ${utxo.txid}:${utxo.vout} (${utxo.satoshis} sats)`)
  }

  const { wif } = await loadWallet(walletName)
  const approval = ps009v2.buildApprovalTransaction({
    utxid: announcementTxid.toLowerCase(),
    utxos: [enrichUtxo(utxo)],
    council,
    privKeys: [wif],
    referenceAddress,
    fee
  })

  const out = {
    mode: 'approval-partial',
    hex: approval.hex,
    provisionalTxid: approval.txid,
    signatures: approval.signatures,
    complete: approval.complete,
    utxo: publicUtxo(utxo)
  }
  console.log(JSON.stringify(out, null, 2))
  if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n')
}

async function approvalComplete (args) {
  const { flags, positionals } = scanArgs(args, [])
  if (positionals.length < 2 || positionals.length > 3) {
    throw new UsageError('approval-complete requires <partial-json-file> <wallet> [out-file]')
  }
  const partialFile = positionals[0]
  const walletName = positionals[1]
  const outFile = positionals[2]

  const doc = readPartialJson(partialFile)
  if (!doc.utxo || typeof doc.utxo !== 'object') {
    throw new Error(`partial file ${partialFile} is missing utxo`)
  }
  const utxo = normalizeUtxoObject(doc.utxo, 'partial utxo')

  await completeTransaction({
    mode: 'approval-complete',
    hex: doc.hex,
    utxo,
    walletName,
    outFile,
    broadcast: Boolean(flags.broadcast)
  })
}

async function main () {
  const command = process.argv[2]
  const args = process.argv.slice(3)

  if (command === 'announce-partial') {
    await announcePartial(args)
  } else if (command === 'announce-complete') {
    await announceComplete(args)
  } else if (command === 'approval-partial') {
    await approvalPartial(args)
  } else if (command === 'approval-complete') {
    await approvalComplete(args)
  } else {
    throw new UsageError(`unknown subcommand: ${command || '(none)'}`)
  }
}

try {
  await main()
} catch (err) {
  if (err instanceof UsageError) {
    console.error(err.message)
    usage()
  } else {
    console.error(`Error: ${err.message}`)
  }
  process.exit(1)
}
