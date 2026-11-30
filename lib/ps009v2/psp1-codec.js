/*
  PS009 v2 / PS010 section 4.1 - `PSP1` pool-registry announcement codec.

  Wire layout (normative, PS010 section 4.1):

    scriptPubKey ASM (vout[0]):
      OP_RETURN
      OP_PUSHDATA 50535031          # "PSP1"
      OP_PUSHDATA 01                # version = 1 (1 byte)
      OP_PUSHDATA <poolCashAddrUtf8>
      OP_PUSHDATA <validFromHeightLE8>
      OP_PUSHDATA <satsPerMbLE8>
      OP_PUSHDATA <prevRegistryTxidBin32>

    Detection: script hex contains 6a0450535031.

  Field rules:
    - version must be 0x01; unknown versions are rejected.
    - poolCashAddr is UTF-8 cashaddr *with* the network prefix. P2SH32 pool
      addresses are accepted (bitcore-lib-cash 8.25.x can not decode them, so
      only the prefix/charset are validated here).
    - validFromHeight and satsPerMb are uint64 little-endian, always 8 bytes.
    - prevRegistryTxid is 32 raw bytes in Bitcoin internal byte order. This
      codec takes/returns the *displayed* txid hex (the form explorers show)
      and reverses to/from internal order, per PS010's implementation note.
*/

import {
  dataPushes,
  decodeTxidInternal,
  decodeUint64LE,
  encodeTxidInternal,
  encodeUint64LE,
  extractVout0ScriptHex,
  isOpReturn,
  opReturnScript
} from './script.js'

const PSP1_LOKAD = 'PSP1'
const PSP1_LOKAD_HEX = '50535031'
const PSP1_VERSION = 1
const PSP1_DETECTION_PREFIX = '6a0450535031'
const ZERO_TXID = '0'.repeat(64)

// Cashaddr prefixes accepted in the poolCashAddr field. PS010 says
// 'bitcoincash:' (mainnet); testnet/chipnet use 'bchtest:'.
const POOL_ADDR_PREFIXES = ['bitcoincash:', 'bchtest:']

function psp1Error (code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

// Encode a PSP1 registry announcement into a vout[0] scriptPubKey hex string.
function encodePsP1 (inObj = {}) {
  const {
    poolCashAddr,
    satsPerMb,
    validFromHeight,
    prevRegistryTxid = ZERO_TXID,
    version = PSP1_VERSION
  } = inObj

  if (typeof poolCashAddr !== 'string') {
    throw new Error('poolCashAddr is required (UTF-8 cashaddr, including the network prefix)')
  }

  const prefixOk = POOL_ADDR_PREFIXES.some(prefix => poolCashAddr.startsWith(prefix))
  if (!prefixOk) {
    throw new Error(`poolCashAddr must start with one of: ${POOL_ADDR_PREFIXES.join(', ')}`)
  }
  if (!/^[a-z0-9:]+$/.test(poolCashAddr)) {
    throw new Error('poolCashAddr must be a lowercase cashaddr string')
  }

  if (version !== PSP1_VERSION) {
    throw new Error(`Unsupported PSP1 version: ${version} (only ${PSP1_VERSION} is defined)`)
  }

  if (validFromHeight === undefined || validFromHeight === null) {
    throw new Error('validFromHeight is required')
  }

  const pushes = [
    Buffer.from(PSP1_LOKAD_HEX, 'hex'),
    Buffer.from([version]),
    Buffer.from(poolCashAddr, 'utf8'),
    encodeUint64LE(validFromHeight, 'validFromHeight'),
    encodeUint64LE(satsPerMb, 'satsPerMb'),
    encodeTxidInternal(prevRegistryTxid, 'prevRegistryTxid')
  ]

  const scriptHex = opReturnScript(pushes)

  return {
    lokad: PSP1_LOKAD,
    version,
    poolCashAddr,
    validFromHeight: Number(validFromHeight),
    satsPerMb: Number(satsPerMb),
    prevRegistryTxid: prevRegistryTxid.toLowerCase(),
    scriptHex
  }
}

// Cheap detection check, per PS010: 'OP_RETURN hex contains 6a0450535031'.
function isPsP1Record (input) {
  try {
    const scriptHex = extractVout0ScriptHex(input)
    return scriptHex.toLowerCase().startsWith(PSP1_DETECTION_PREFIX)
  } catch (err) {
    return false
  }
}

/*
  Parse a PSP1 announcement.

  Returns the decoded record, or null when vout[0] is not a PSP1 record.
  Throws (with err.code set) when vout[0] *is* a PSP1 record but is malformed:
  wrong number of pushes, unknown version, bad field lengths, bad UTF-8.
*/
function parsePsP1Record (input) {
  const scriptHex = extractVout0ScriptHex(input)

  if (!isOpReturn(scriptHex)) return null

  let pushes
  try {
    pushes = dataPushes(scriptHex)
  } catch (err) {
    // Only report a malformed record if it looks like PSP1; otherwise it is
    // simply not a PSP1 record.
    if (scriptHex.toLowerCase().includes(PSP1_LOKAD_HEX)) {
      throw psp1Error('ERR_PSP1_MALFORMED', `Malformed PSP1 pushdata: ${err.message}`)
    }
    return null
  }

  if (pushes.length === 0) return null
  if (pushes[0].toString('hex') !== PSP1_LOKAD_HEX) return null

  if (pushes.length !== 6) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 record must contain exactly 6 pushes (lokad, version, poolCashAddr, validFromHeight, satsPerMb, prevRegistryTxid); found ${pushes.length}`)
  }

  const [, versionBuf, addrBuf, heightBuf, satsBuf, prevTxidBuf] = pushes

  if (versionBuf.length !== 1) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 version push must be exactly 1 byte; found ${versionBuf.length}`)
  }
  if (versionBuf[0] !== PSP1_VERSION) {
    throw psp1Error('ERR_PSP1_UNKNOWN_VERSION', `Unknown PSP1 version: ${versionBuf[0]}`)
  }

  let poolCashAddr
  try {
    poolCashAddr = addrBuf.toString('utf8')
  } catch (err) {
    throw psp1Error('ERR_PSP1_MALFORMED', errorMessage('PSP1 poolCashAddr is not valid UTF-8', err))
  }

  if (!POOL_ADDR_PREFIXES.some(prefix => poolCashAddr.startsWith(prefix))) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 poolCashAddr must start with one of: ${POOL_ADDR_PREFIXES.join(', ')}`)
  }
  if (!/^[a-z0-9:]+$/.test(poolCashAddr)) {
    throw psp1Error('ERR_PSP1_MALFORMED', 'PSP1 poolCashAddr must be a lowercase cashaddr string')
  }

  if (heightBuf.length !== 8) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 validFromHeight must be 8 bytes; found ${heightBuf.length}`)
  }
  if (satsBuf.length !== 8) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 satsPerMb must be 8 bytes; found ${satsBuf.length}`)
  }
  if (prevTxidBuf.length !== 32) {
    throw psp1Error('ERR_PSP1_MALFORMED', `PSP1 prevRegistryTxid must be 32 bytes; found ${prevTxidBuf.length}`)
  }

  return {
    txid: null, // filled in by the validator/providers; not encoded on chain
    lokad: PSP1_LOKAD,
    version: versionBuf[0],
    poolCashAddr,
    validFromHeight: decodeUint64LE(heightBuf, 'validFromHeight'),
    satsPerMb: decodeUint64LE(satsBuf, 'satsPerMb'),
    prevRegistryTxid: decodeTxidInternal(prevTxidBuf, 'prevRegistryTxid'),
    scriptHex
  }
}

function errorMessage (prefix, err) {
  return `${prefix}: ${err && err.message ? err.message : err}`
}

// ----------------------------------------------------------------
// PS010 sections 4.3 / 4.4 - append-only chain rule + epoch interval
// ----------------------------------------------------------------

// Pull a decoded record out of a registry entry. Entries may carry a decoded
// `record`, a `scriptHex`, or be one of those directly.
function entryRecord (entry) {
  if (!entry) return null
  if (typeof entry === 'string') return parsePsP1Record(entry)
  // Nested shapes are accepted: { record }, a buildUpdateTransaction() result
  // ({ record: { scriptHex, ... } }), a decoded record, or { scriptHex }.
  if (entry.record) return entryRecord(entry.record)
  if (entry.scriptHex) return parsePsP1Record(entry.scriptHex)
  if (entry.prevRegistryTxid !== undefined && entry.validFromHeight !== undefined) return entry
  return parsePsP1Record(entry)
}

/*
  Verify the PS010 section 4.3 chain rule over registry epochs, oldest first:

    - the first entry is genesis and its prevRegistryTxid is 32 zero bytes,
    - every later entry's prevRegistryTxid equals the previous entry's txid
      (no gaps, no forks - two children of the same parent can not both pass),
    - validFromHeight strictly increases, so the section 4.4 epoch intervals
      [H_i, H_{i+1}) are never empty,
    - a txid appears at most once.

  Input: entries = [{ txid, record | scriptHex }]
  Output: { valid, length, epochs, errors: [{ index, code, txid, message }] }
*/
function validateRegistryChain (entries) {
  if (!Array.isArray(entries)) {
    throw new Error('entries must be an array of { txid, record | scriptHex }, oldest first')
  }

  const errors = []
  const epochs = []
  const seenTxids = new Set()

  let previousTxid = null
  let previousHeight = null

  function fail (index, code, message, txid) {
    errors.push({ index, code, txid: txid || null, message })
  }

  entries.forEach((entry, index) => {
    const txid = entry && typeof entry.txid === 'string' ? entry.txid.toLowerCase() : null

    let record = null
    try {
      record = entryRecord(entry)
    } catch (err) {
      fail(index, err.code || 'ERR_PSP1_MALFORMED', errorMessage('PSP1 record could not be decoded', err), txid)
      return
    }

    if (!record) {
      fail(index, 'ERR_REGISTRY_NOT_PSP1', 'Entry is not a PSP1 registry record', txid)
      return
    }

    if (!txid) {
      fail(index, 'ERR_REGISTRY_TXID_MISSING', 'Registry entry is missing its txid', null)
      return
    }

    if (seenTxids.has(txid)) {
      fail(index, 'ERR_REGISTRY_DUPLICATE_TXID', `Registry txid ${txid} appears more than once`, txid)
      return
    }

    if (index === 0) {
      if (record.prevRegistryTxid !== ZERO_TXID) {
        fail(index, 'ERR_REGISTRY_GENESIS_PREV_NONZERO', `Genesis registry record must have a zero prevRegistryTxid, found ${record.prevRegistryTxid}`, txid)
      }
    } else if (record.prevRegistryTxid !== previousTxid) {
      fail(index, 'ERR_REGISTRY_CHAIN_MISMATCH', `prevRegistryTxid ${record.prevRegistryTxid} does not link to the previous registry txid ${previousTxid}`, txid)
    }

    if (previousHeight !== null && record.validFromHeight <= previousHeight) {
      fail(index, 'ERR_REGISTRY_HEIGHT_NOT_INCREASING', `validFromHeight ${record.validFromHeight} must be greater than the previous epoch's ${previousHeight} (PS010 section 4.4)`, txid)
    }

    seenTxids.add(txid)
    previousTxid = txid
    previousHeight = record.validFromHeight

    epochs.push({
      index,
      txid,
      poolCashAddr: record.poolCashAddr,
      validFromHeight: record.validFromHeight,
      satsPerMb: record.satsPerMb,
      prevRegistryTxid: record.prevRegistryTxid
    })
  })

  return {
    valid: errors.length === 0,
    length: epochs.length,
    epochs,
    errors
  }
}

/*
  Resolve which registry epoch is in force at a claim height (PS010 section
  4.4): epoch i with validFromHeight H_i covers `[H_i, H_{i+1})`, and the
  latest epoch covers `[H_latest, +infinity)`. Resolution is a function of
  height only - never of wall clock time or the current tip.

  Input: { epochs | chain, height }
  Output: { epoch, index, validFromHeight, nextHeight } or null when the
          height precedes the first epoch.
*/
function resolveRegistryEpoch (inObj = {}) {
  const { height } = inObj

  const input = inObj.epochs || (inObj.chain && inObj.chain.epochs)
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error('epochs must be a non-empty array of registry epochs')
  }
  if (!Number.isInteger(height) || height < 0) {
    throw new Error('height must be a non-negative integer block height')
  }

  const epochs = input
    .map(entryRecord)
    .filter(record => record && Number.isInteger(record.validFromHeight))
    .sort((a, b) => a.validFromHeight - b.validFromHeight)

  if (epochs.length === 0) {
    throw new Error('epochs must include at least one record with a validFromHeight')
  }

  for (let i = 0; i < epochs.length; i++) {
    const epoch = epochs[i]
    const nextHeight = i + 1 < epochs.length ? epochs[i + 1].validFromHeight : null

    const afterStart = height >= epoch.validFromHeight
    const beforeEnd = nextHeight === null || height < nextHeight

    if (afterStart && beforeEnd) {
      return { epoch, index: i, validFromHeight: epoch.validFromHeight, nextHeight }
    }
  }

  return null
}

export {
  PSP1_LOKAD,
  PSP1_LOKAD_HEX,
  PSP1_VERSION,
  PSP1_DETECTION_PREFIX,
  ZERO_TXID,
  POOL_ADDR_PREFIXES,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record,
  validateRegistryChain,
  resolveRegistryEpoch
}

export default {
  encodePsP1,
  isPsP1Record,
  parsePsP1Record,
  validateRegistryChain,
  resolveRegistryEpoch
}
