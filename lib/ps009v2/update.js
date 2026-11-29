/*
  PS009 v2 - Update Transaction (UT) and PS010 `PSP1` registry record codec.

  Two on-chain records live here:

  1. The PS010 section 4.1 registry announcement:
       OP_RETURN
         push 'PSP1'            (50535031, 4 bytes)
         push 0x01             (version, 1 byte)
         push poolCashAddr     (UTF-8, with 'bitcoincash:' prefix)
         push validFromHeight  (uint64, 8 bytes, little-endian)
         push satsPerMb        (uint64, 8 bytes, little-endian)
         push prevRegistryTxid (32 raw bytes, internal byte order)
     Detection prefix: 6a0450535031.

  2. The PS009 v2 section 4 Update Transaction OP_RETURN:
       OP_RETURN { "cid": ..., "endorses": <PSP1 announcement txid>, "ts": ... }
     (section 4.1). A bare UTF-8 CID, as described in section 4 prose, is also
     accepted by the parser.

  Reference-first: nothing here talks to a node. `buildUpdateTransaction()`
  needs injected UTXOs and (optionally) private keys.
*/

import { encodePsP1 } from './psp1-codec.js'

import {
  dataPushes,
  extractVout0ScriptHex,
  isOpReturn,
  opReturnScript
} from './script.js'

import { buildTransaction } from './tx.js'

// The Update Transaction carries an IPFS CID as UTF-8. PS009 v2 section 4.1
// shows it wrapped in JSON, with the `endorses` field binding the UT to a
// specific on-chain PSP1 announcement.
function buildUpdateOpReturn (inObj = {}) {
  const { cid, endorses, ts } = inObj

  if (typeof cid !== 'string' || cid.trim().length === 0) {
    throw new Error('cid is required (the IPFS CID of the council membership document)')
  }
  if (endorses !== undefined && endorses !== null) {
    if (typeof endorses !== 'string' || !/^[0-9a-fA-F]{64}$/.test(endorses)) {
      throw new Error('endorses must be a 64-character hex PSP1 announcement txid')
    }
  }

  // Preserve the property order from the spec example: cid, endorses, ts.
  const doc = { cid }
  if (endorses) doc.endorses = endorses.toLowerCase()
  if (ts !== undefined && ts !== null) {
    if (!Number.isInteger(ts)) throw new Error('ts must be an integer (milliseconds since epoch)')
    doc.ts = ts
  }

  const json = JSON.stringify(doc)

  return {
    scriptHex: opReturnScript([Buffer.from(json, 'utf8')]),
    json,
    cid,
    endorses: doc.endorses,
    ts: doc.ts
  }
}

// Parse an Update Transaction OP_RETURN. Returns null when the first output is
// not an OP_RETURN (or carries no payload). Throws when it is an OP_RETURN
// with a payload that is neither JSON nor a plausible CID.
function parseUpdateRecord (input) {
  const scriptHex = extractVout0ScriptHex(input)

  if (!isOpReturn(scriptHex)) return null

  const pushes = dataPushes(scriptHex).filter(push => push.length > 0)
  if (pushes.length === 0) return null

  // v1 Update Transactions prefix the payload with an empty push
  // (OP_RETURN OP_0 OP_PUSHDATA1 <json>). Taking the first non-empty push is
  // tolerant of that and of a leading OP_RETURN-version push.
  const payload = pushes[0]

  let text
  try {
    text = payload.toString('utf8')
  } catch (err) {
    return null
  }

  const record = {
    scriptHex,
    text,
    cid: null,
    endorses: null,
    ts: null,
    mode: null,
    json: null
  }

  if (text.trim().startsWith('{')) {
    let doc
    try {
      doc = JSON.parse(text)
    } catch (err) {
      const parseErr = new Error(`Update Transaction OP_RETURN contains invalid JSON: ${err.message}`)
      parseErr.code = 'ERR_UPDATE_RECORD_MALFORMED'
      throw parseErr
    }

    if (typeof doc.cid !== 'string' || doc.cid.length === 0) {
      const err = new Error('Update Transaction JSON is missing the required "cid" property')
      err.code = 'ERR_UPDATE_RECORD_MALFORMED'
      throw err
    }
    if (doc.endorses !== undefined && doc.endorses !== null) {
      if (typeof doc.endorses !== 'string' || !/^[0-9a-fA-F]{64}$/.test(doc.endorses)) {
        const err = new Error('Update Transaction JSON "endorses" must be a 64-character hex txid')
        err.code = 'ERR_UPDATE_RECORD_MALFORMED'
        throw err
      }
      record.endorses = doc.endorses.toLowerCase()
    }

    record.mode = 'json'
    record.json = doc
    record.cid = doc.cid
    record.ts = doc.ts === undefined ? null : doc.ts

    return record
  }

  // Bare CID form (section 4 prose: "an OP_RETURN containing an IPFS CID").
  if (!/^\S+$/.test(text)) {
    const err = new Error('Update Transaction OP_RETURN is neither JSON nor a bare CID')
    err.code = 'ERR_UPDATE_RECORD_MALFORMED'
    throw err
  }

  record.mode = 'cid'
  record.cid = text

  return record
}

/*
  Build an Update Transaction (PS009 v2 section 4) - or, when given the PSP010
  registry fields instead of a CID, the `PSP1` announcement transaction that
  the UT endorses.

  Update mode (section 4 / 4.1):
    buildUpdateTransaction({ cid, endorses, ts, inputs, privKeys, changeAddress })

  Announcement mode (PS010 section 4.1):
    buildUpdateTransaction({
      poolCashAddr, satsPerMb, validFromHeight, prevRegistryTxid,
      inputs,               // UTXOs, normally at the council P2SH address
      council,              // deriveCouncilAddress() output (for n-of-m signing)
      privKeys              // optional; n-of-m subset for partial signing
    })

  Both modes put the record in vout[0] and are pure/local.
*/
function buildUpdateTransaction (inObj = {}) {
  const {
    cid,
    endorses,
    ts,
    poolCashAddr,
    satsPerMb,
    validFromHeight,
    prevRegistryTxid,
    inputs,
    privKeys,
    council,
    changeAddress,
    fee,
    network
  } = inObj

  const hasPsP1Fields = poolCashAddr !== undefined ||
    satsPerMb !== undefined ||
    validFromHeight !== undefined

  if (cid && hasPsP1Fields) {
    throw new Error('Pass either { cid } (Update Transaction) or the PSP1 epoch fields (announcement), not both')
  }

  let mode
  let opReturn
  let record

  if (hasPsP1Fields) {
    mode = 'announcement'
    record = encodePsP1({
      poolCashAddr,
      satsPerMb,
      validFromHeight,
      prevRegistryTxid
    })
    opReturn = record.scriptHex
  } else {
    mode = 'update'
    record = buildUpdateOpReturn({ cid, endorses, ts })
    opReturn = record.scriptHex
  }

  const built = buildTransaction({
    opReturnScriptHex: opReturn,
    inputs,
    privKeys,
    council,
    changeAddress,
    fee,
    network
  })

  const out = Object.assign({}, built, {
    mode,
    opReturnHex: opReturn,
    record
  })

  return out
}

export {
  buildUpdateOpReturn,
  parseUpdateRecord,
  buildUpdateTransaction
}

export default {
  buildUpdateOpReturn,
  parseUpdateRecord,
  buildUpdateTransaction
}
