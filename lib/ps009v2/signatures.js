/*
  PS009 v2 - P2SH multisig signature inspection/verification.

  Used by validateApproval() step 9 ("assert the Approval Transaction's first
  input spends from that multisig address (i.e. it was signed by the n-of-m
  council keys)").

  No network access: the caller supplies the spending transaction and the
  prevout scriptPubKey + amount.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import { dataPushes } from './script.js'

// DER signatures end with the 1-byte sighash type. bitcore uses
// SIGHASH_ALL | SIGHASH_FORKID (0x41) for BCH.
const SIGHASH_ALL_FORKID = 0x41

// Count signature pushes in a P2SH multisig scriptSig. A multisig scriptSig is
// OP_0 <sig>... <redeemScript>; the redeem script is the final push and is
// not a signature.
function countMultisigSignatures (scriptSigHex) {
  if (typeof scriptSigHex !== 'string' || scriptSigHex.length === 0) return 0

  let pushes
  try {
    pushes = dataPushes(scriptSigHex)
  } catch (err) {
    return 0
  }

  let count = 0
  for (let i = 0; i < pushes.length; i++) {
    const push = pushes[i]
    // The final push is the redeem script (starts with a small-integer
    // opcode for m, i.e. 0x51-0x60, and ends with OP_CHECKMULTISIG 0xae).
    const isLast = i === pushes.length - 1
    if (isLast && push.length > 1 && push[0] >= 0x51 && push[0] <= 0x60 && push[push.length - 1] === 0xae) {
      continue
    }
    if (push.length > 8 && push[push.length - 1] === SIGHASH_ALL_FORKID) {
      count++
    }
  }

  return count
}

/*
  Verify that a transaction input is a valid spend of a P2SH multisig output.

  The Bitcoin script interpreter enforces the redeem script's m-of-n
  threshold, so `true` means at least `requiredSignatures` valid signatures
  were present and the redeem script hashes to the supplied P2SH output.

  Input:
    txHex            - full spending transaction hex
    inputIndex       - vin index (default 0)
    scriptPubKeyHex  - the prevout P2SH locking script hex (a914...87)
    satoshis         - the prevout amount (required for BCH FORKID sighash)

  Output:
    { valid, reason, error }
*/
function verifyMultisigSpend (inObj = {}) {
  const {
    txHex,
    inputIndex = 0,
    scriptPubKeyHex,
    satoshis
  } = inObj

  if (typeof txHex !== 'string' || txHex.length === 0) {
    throw new Error('txHex is required')
  }
  if (typeof scriptPubKeyHex !== 'string' || !/^[0-9a-fA-F]+$/.test(scriptPubKeyHex)) {
    throw new Error('scriptPubKeyHex is required')
  }
  if (!Number.isInteger(satoshis) || satoshis <= 0) {
    throw new Error('satoshis (prevout amount) is required for BCH FORKID signature checks')
  }

  const tx = new bitcore.Transaction(txHex)
  if (!tx.inputs[inputIndex]) {
    return { valid: false, reason: 'INPUT_INDEX_OUT_OF_RANGE', error: null }
  }

  const scriptPubKey = new bitcore.Script(scriptPubKeyHex)
  const Interpreter = bitcore.Script.Interpreter

  const flags = Interpreter.SCRIPT_VERIFY_P2SH |
    Interpreter.SCRIPT_VERIFY_STRICTENC |
    Interpreter.SCRIPT_ENABLE_SIGHASH_FORKID

  const interpreter = new Interpreter()

  let valid = false
  try {
    valid = interpreter.verify(
      tx.inputs[inputIndex].script,
      scriptPubKey,
      tx,
      inputIndex,
      flags,
      new bitcore.crypto.BN(satoshis)
    )
  } catch (err) {
    return { valid: false, reason: 'SCRIPT_EVALUATION_ERROR', error: err.message }
  }

  return {
    valid,
    reason: valid ? null : (interpreter.errstr || 'SCRIPT_VERIFY_FAILED'),
    error: null
  }
}

export {
  SIGHASH_ALL_FORKID,
  countMultisigSignatures,
  verifyMultisigSpend
}

export default { countMultisigSignatures, verifyMultisigSpend }
