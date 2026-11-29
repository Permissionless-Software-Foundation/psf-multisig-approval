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

export {
  PSP1_LOKAD,
  PSP1_LOKAD_HEX,
  PSP1_VERSION,
  PSP1_DETECTION_PREFIX,
  ZERO_TXID,
  POOL_ADDR_PREFIXES,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record
}

export default {
  encodePsP1,
  isPsP1Record,
  parsePsP1Record
}
