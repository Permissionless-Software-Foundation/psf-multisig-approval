/*
  PS009 v2 - low-level Bitcoin script helpers.

  No network access. Strict parsing: malformed pushdata is rejected rather
  than truncated (the same rule PS010 section 5.3 applies to Pin Claims).
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

// Bitcoin script opcodes used by this library.
const OP_RETURN = 0x6a
const OP_PUSHDATA1 = 0x4c
const OP_PUSHDATA2 = 0x4d
const OP_PUSHDATA4 = 0x4e

const MAX_UINT64 = BigInt('18446744073709551615')
const B256 = BigInt(256)

// Encode a Buffer as a Bitcoin script push (data push only).
function encodePushData (data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const len = buf.length

  if (len < OP_PUSHDATA1) {
    return Buffer.concat([Buffer.from([len]), buf])
  }
  if (len <= 0xff) {
    return Buffer.concat([Buffer.from([OP_PUSHDATA1, len]), buf])
  }
  if (len <= 0xffff) {
    const header = Buffer.alloc(3)
    header[0] = OP_PUSHDATA2
    header.writeUInt16LE(len, 1)
    return Buffer.concat([header, buf])
  }

  const header = Buffer.alloc(5)
  header[0] = OP_PUSHDATA4
  header.writeUInt32LE(len, 1)
  return Buffer.concat([header, buf])
}

// Read every push in a script hex string. Throws on truncated pushes.
function readScriptPushes (scriptHex) {
  if (typeof scriptHex !== 'string' || !/^[0-9a-fA-F]*$/.test(scriptHex) || scriptHex.length % 2 !== 0) {
    throw new Error('script must be an even-length hex string')
  }

  const buf = Buffer.from(scriptHex, 'hex')
  const pushes = []
  let i = 0

  while (i < buf.length) {
    const opcode = buf[i]
    i++

    let len = null
    if (opcode < OP_PUSHDATA1) {
      len = opcode
    } else if (opcode === OP_PUSHDATA1) {
      if (i + 1 > buf.length) throw new Error('truncated OP_PUSHDATA1 length')
      len = buf[i]
      i += 1
    } else if (opcode === OP_PUSHDATA2) {
      if (i + 2 > buf.length) throw new Error('truncated OP_PUSHDATA2 length')
      len = buf.readUInt16LE(i)
      i += 2
    } else if (opcode === OP_PUSHDATA4) {
      if (i + 4 > buf.length) throw new Error('truncated OP_PUSHDATA4 length')
      len = buf.readUInt32LE(i)
      i += 4
    } else {
      // Non-push opcode: keep it as a marker so callers can reject scripts
      // that are not pure data pushes (OP_RETURN outputs must be push-only).
      pushes.push({ opcode })
      continue
    }

    if (i + len > buf.length) {
      throw new Error('truncated script push data')
    }

    pushes.push({ opcode, data: buf.slice(i, i + len) })
    i += len
  }

  return pushes
}

// Return only the data pushes of a script, ignoring non-push opcodes.
function dataPushes (scriptHex) {
  const pushes = readScriptPushes(scriptHex)
  const out = []
  for (const push of pushes) {
    if (push.data) out.push(push.data)
  }
  return out
}

// Build a script hex string from an array of data buffers (each becomes one
// data push).
function scriptFromPushes (pushes) {
  return Buffer.concat(pushes.map(push => encodePushData(push))).toString('hex')
}

// Build an OP_RETURN script from an array of data buffers.
function opReturnScript (pushes) {
  return '6a' + scriptFromPushes(pushes)
}

// Parse an ASM string (as produced by bitcore's Script#toASM) into a script.
// bitcore 8.25's own fromString() can not round-trip OP_RETURN data pushes, so
// accepted tokens are: a numeric length (ignored, the following token's own
// length is authoritative), `0x<hex>` data pushes, and bare hex data pushes.
function asmToScriptHex (asm) {
  if (typeof asm !== 'string' || asm.length === 0) {
    throw new Error('ASM string is required')
  }

  const tokens = asm.trim().split(/\s+/)

  if (tokens[0] !== 'OP_RETURN') {
    throw new Error('only OP_RETURN scripts can be parsed from ASM')
  }

  const pushes = []
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]

    // Some tools print '<len> 0x<data>' for each push. Only treat a numeric
    // token as a length when the following token is an explicit 0x push: a
    // pushed payload can itself be all digits (e.g. ASCII-hex data).
    if (/^[0-9]+$/.test(token) && tokens[i + 1] && tokens[i + 1].startsWith('0x')) {
      continue
    }

    if (token.startsWith('0x') && isHexString(token.slice(2))) {
      pushes.push(Buffer.from(token.slice(2), 'hex'))
      continue
    }

    if (isHexString(token)) {
      pushes.push(Buffer.from(token, 'hex'))
      continue
    }

    throw new Error(`unsupported ASM token: ${token}`)
  }

  return opReturnScript(pushes)
}

function isHexString (str) {
  return typeof str === 'string' && str.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(str)
}

// Normalize any of the accepted "script or transaction" inputs into a
// vout[0] scriptPubKey hex string:
//   - script hex
//   - script ASM (e.g. 'OP_RETURN 50535031 ...')
//   - a transaction details object (bch-api/Fulcrum shape or bitcore shape)
//   - a raw transaction hex wrapped in { hex }
//   - the output of buildUpdateTransaction()/buildApprovalTransaction()
function extractVout0ScriptHex (input) {
  if (input === null || input === undefined) {
    throw new Error('transaction or script is required')
  }

  if (typeof input === 'string') {
    const str = input.trim()

    if (str.startsWith('OP_')) {
      return asmToScriptHex(str)
    }

    if (isHexString(str)) {
      // A raw transaction hex (version byte first) is not a script; a vout[0]
      // OP_RETURN script starts with 6a. Prefer the script interpretation only
      // when it starts with OP_RETURN, otherwise try the transaction.
      if (str.slice(0, 2).toLowerCase() === '6a') return str.toLowerCase()

      try {
        const tx = new bitcore.Transaction(str)
        if (tx.outputs[0]) return tx.outputs[0].script.toHex()
      } catch (err) {
        // Fall through and treat it as a script.
      }

      return str.toLowerCase()
    }

    throw new Error('string input must be a script hex, transaction hex, or script ASM string')
  }

  if (typeof input !== 'object') {
    throw new Error('transaction or script input must be a string or object')
  }

  // Unwrap builder output ({ tx, hex, ... }) and { txDetails } wrappers.
  if (input.tx && typeof input.hex === 'string' && !input.vout && !input.outputs) {
    return extractVout0ScriptHex(input.hex)
  }
  if (input.hex && !input.vout && !input.outputs) {
    return extractVout0ScriptHex(input.hex)
  }
  if (input.tx && input.tx.vout) {
    return extractVout0ScriptHex(input.tx)
  }
  if (input.txDetails && input.txDetails.vout) {
    return extractVout0ScriptHex(input.txDetails)
  }

  if (Array.isArray(input.vout)) {
    if (!input.vout[0]) throw new Error('transaction has no vout[0]')
    return scriptHexFromVout(input.vout[0])
  }

  // bitcore Transaction#toObject() shape.
  if (Array.isArray(input.outputs)) {
    if (!input.outputs[0]) throw new Error('transaction has no outputs[0]')
    return scriptHexFromVout(input.outputs[0])
  }

  throw new Error('could not find a vout[0] scriptPubKey in the supplied transaction object')
}

function scriptHexFromVout (vout) {
  if (typeof vout.script === 'string') return vout.script.toLowerCase()
  if (typeof vout.scriptPubKey === 'string') return vout.scriptPubKey.toLowerCase()
  if (vout.scriptPubKey && typeof vout.scriptPubKey.hex === 'string') {
    return vout.scriptPubKey.hex.toLowerCase()
  }
  if (vout.script && typeof vout.script.toHex === 'function') {
    return vout.script.toHex()
  }
  throw new Error('vout entry has no scriptPubKey hex')
}

function isOpReturn (scriptHex) {
  return typeof scriptHex === 'string' && scriptHex.slice(0, 2).toLowerCase() === '6a'
}

// ----- uint64 little-endian helpers (PS010 section 4.1) -----

// Encode a non-negative integer (Number, BigInt, or decimal string) as 8 bytes
// little-endian, per PS010 section 4.1 ("use 8 bytes even if height fits in 4").
function encodeUint64LE (value, fieldName) {
  const name = fieldName || 'value'
  let big

  if (typeof value === 'bigint') {
    big = value
  } else if (typeof value === 'number' || typeof value === 'string') {
    const str = String(value)
    if (!/^[0-9]+$/.test(str)) {
      throw new Error(`${name} must be a non-negative integer`)
    }
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
      throw new Error(`${name} must be a safe integer (or pass a decimal string / BigInt)`)
    }
    big = BigInt(str)
  } else {
    throw new Error(`${name} must be a non-negative integer`)
  }

  if (big < BigInt(0) || big > MAX_UINT64) {
    throw new Error(`${name} does not fit in a uint64`)
  }

  const buf = Buffer.alloc(8)
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(big % B256)
    big = big / B256
  }

  return buf
}

// Decode 8 little-endian bytes. Returns a Number when the value is a safe
// integer (all real heights and rates), otherwise a BigInt so no precision is
// silently lost.
function decodeUint64LE (buf, fieldName) {
  const name = fieldName || 'value'
  if (!Buffer.isBuffer(buf) || buf.length !== 8) {
    throw new Error(`${name} must be an 8-byte buffer`)
  }

  let big = BigInt(0)
  for (let i = 7; i >= 0; i--) {
    big = big * B256 + BigInt(buf[i])
  }

  if (big <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(big)
  return big
}

// Encode a displayed txid (big-endian hex, the form explorers show) into the
// 32 raw bytes in Bitcoin internal byte order, as PS010 section 4.1 requires
// for prevRegistryTxid.
function encodeTxidInternal (txidHex, fieldName) {
  const name = fieldName || 'txid'
  if (typeof txidHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(txidHex)) {
    throw new Error(`${name} must be a 64-character hex txid`)
  }
  return Buffer.from(txidHex, 'hex').reverse()
}

// Inverse of encodeTxidInternal(): raw internal bytes -> displayed txid hex.
function decodeTxidInternal (buf, fieldName) {
  const name = fieldName || 'txid'
  if (!Buffer.isBuffer(buf) || buf.length !== 32) {
    throw new Error(`${name} must be a 32-byte buffer`)
  }
  return Buffer.from(buf).reverse().toString('hex')
}

export {
  OP_RETURN,
  OP_PUSHDATA1,
  OP_PUSHDATA2,
  OP_PUSHDATA4,
  MAX_UINT64,
  encodePushData,
  readScriptPushes,
  dataPushes,
  scriptFromPushes,
  opReturnScript,
  asmToScriptHex,
  extractVout0ScriptHex,
  scriptHexFromVout,
  isOpReturn,
  isHexString,
  encodeUint64LE,
  decodeUint64LE,
  encodeTxidInternal,
  decodeTxidInternal
}

export default {
  encodePushData,
  readScriptPushes,
  dataPushes,
  scriptFromPushes,
  opReturnScript,
  asmToScriptHex,
  extractVout0ScriptHex,
  isOpReturn,
  encodeUint64LE,
  decodeUint64LE,
  encodeTxidInternal,
  decodeTxidInternal
}
