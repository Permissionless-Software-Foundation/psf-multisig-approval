/*
  PS009 v2 - shared transaction building helpers.

  These are thin, deterministic wrappers around bitcore-lib-cash. They are
  deliberately network-free: no broadcasting, no wallet, no node RPC. Callers
  inject UTXOs and (optionally) private keys; the helpers build and sign the
  transaction locally.

  Two signing modes are supported:

  - P2PKH inputs (Update Transactions, PS009 v2 section 4): pass `privKeys`;
    bitcore signs with the supplied keys.
  - P2SH multisig inputs (Approval Transactions, section 5 / section 6 step 9):
    pass `council` (the output of deriveCouncilAddress()) so bitcore creates
    MultiSigScriptHashInput instances, then pass `privKeys`. Any subset of the
    council keys may be supplied; a partially signed transaction is returned
    when fewer than n keys are available, so multiple operators can sign in
    turn (PS009's whole point - see addCouncilSignatures() in approval.js for
    the next signing round).

  Council signing rules enforced here:
    - every supplied key must be one of the council public keys; a key that is
      not on the council is rejected rather than silently ignored, because a
      dropped signature would look to an operator as if they had signed.
    - a repeated key is idempotent (double-signing adds one signature, never
      two).
    - signing stops once the threshold is reached: extra keys beyond n are
      dropped instead of failing the build or producing a scriptSig with more
      signatures than the redeem script consumes.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import { resolveNetwork } from './council.js'

// PS009 v2 section 5: the Approval Transaction must include a dust output
// (546 satoshis) in its second output (index 1).
const DUST_SATOSHIS = 546

// Default miner fee for reference transactions (one input, two/three outputs).
const DEFAULT_FEE = 1000

// Resolve a WIF string or bitcore PrivateKey into a PrivateKey.
function resolvePrivateKey (key, index) {
  if (key instanceof bitcore.PrivateKey) return key

  if (typeof key === 'string') {
    try {
      return new bitcore.PrivateKey(key)
    } catch (err) {
      throw new Error(`privKeys[${index}] is not a valid WIF or hex private key: ${err && err.message ? err.message : err}`)
    }
  }

  throw new Error(`privKeys[${index}] must be a WIF string or a bitcore PrivateKey`)
}

/*
  Resolve the council signing keys for one signing round.

  - rejects any key whose public key is not on the council (fail loud: a
    silently ignored key makes an operator believe they signed),
  - collapses duplicate keys (double-sign is idempotent),
  - keeps the caller's key order, which bitcore re-sorts into redeem-script
    public-key order when it assembles the scriptSig.
*/
function councilSigningKeys (council, privKeys) {
  if (!council || !Array.isArray(council.publicKeys) || council.publicKeys.length === 0) {
    throw new Error('council.publicKeys is required to sign a council P2SH input')
  }

  const councilKeys = new Set(council.publicKeys.map(pubkey => pubkey.toLowerCase()))
  const seen = new Set()
  const keys = []

  privKeys.forEach((key, index) => {
    const privateKey = resolvePrivateKey(key, index)
    const pubkey = privateKey.publicKey.toString()

    if (!councilKeys.has(pubkey)) {
      throw new Error(`privKeys[${index}] (public key ${pubkey}) is not a council public key: only council members may sign an Approval Transaction`)
    }

    if (seen.has(pubkey)) return

    seen.add(pubkey)
    keys.push(privateKey)
  })

  return keys
}

/*
  Sign a council P2SH transaction with the supplied keys, stopping at the
  threshold. Returns the public keys that added a signature in this round.
*/
function signCouncilInputs (tx, council, privKeys) {
  const keys = councilSigningKeys(council, privKeys)
  const signedBy = []

  for (const privateKey of keys) {
    // PS009 v2 section 6 step 9 counts signatures; a scriptSig must never carry
    // more signature pushes than the redeem script's n, and bitcore refuses to
    // add a signature to a fully signed input anyway.
    if (tx.isFullySigned()) break

    tx.sign(privateKey)
    signedBy.push(privateKey.publicKey.toString())
  }

  return signedBy
}

// Normalize a UTXO into the shape bitcore's Transaction#from() expects.
function normalizeUtxo (utxo, index) {
  if (!utxo || typeof utxo !== 'object') {
    throw new Error(`utxo at index ${index} must be an object`)
  }

  const txId = utxo.txId || utxo.txid
  const outputIndex = utxo.outputIndex !== undefined ? utxo.outputIndex : utxo.vout

  if (typeof txId !== 'string' || !/^[0-9a-fA-F]{64}$/.test(txId)) {
    throw new Error(`utxo at index ${index} must include a 64-character txid`)
  }
  if (!Number.isInteger(outputIndex) || outputIndex < 0) {
    throw new Error(`utxo at index ${index} must include a non-negative integer outputIndex`)
  }
  if (!Number.isInteger(utxo.satoshis) || utxo.satoshis <= 0) {
    throw new Error(`utxo at index ${index} must include a positive integer satoshis value`)
  }
  if (typeof utxo.script !== 'string' || !/^[0-9a-fA-F]+$/.test(utxo.script)) {
    throw new Error(`utxo at index ${index} must include the scriptPubKey hex as 'script'`)
  }

  const out = {
    txId: txId.toLowerCase(),
    outputIndex,
    satoshis: utxo.satoshis,
    script: utxo.script.toLowerCase()
  }

  if (utxo.address) out.address = utxo.address

  return out
}

// Build a transaction whose first output is an OP_RETURN, optionally followed
// by explicit outputs, a change output, and signatures.
function buildTransaction (inObj = {}) {
  const {
    opReturnScriptHex,
    inputs,
    outputs = [],
    privKeys = [],
    council,
    changeAddress,
    fee = DEFAULT_FEE
  } = inObj

  if (typeof opReturnScriptHex !== 'string' || !/^6a[0-9a-fA-F]*$/.test(opReturnScriptHex)) {
    throw new Error('opReturnScriptHex must be an OP_RETURN script hex string (starting with 6a)')
  }
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('inputs must be a non-empty array of UTXOs')
  }

  const utxos = inputs.map((utxo, i) => normalizeUtxo(utxo, i))

  const { name } = resolveNetwork(inObj.network)

  const tx = new bitcore.Transaction()

  if (council) {
    // P2SH multisig input(s): tell bitcore the redeem-script public keys and
    // threshold, so it produces a MultiSigScriptHashInput and can assemble
    // the scriptSig (including the redeem script).
    tx.from(utxos, council.publicKeys, council.requiredSignatures)
  } else {
    tx.from(utxos)
  }

  // vout[0] is always the OP_RETURN, per PS009 v2 sections 4 and 5.
  tx.addOutput(new bitcore.Transaction.Output({
    script: new bitcore.Script(opReturnScriptHex),
    satoshis: 0
  }))

  // Additional explicit outputs (e.g. the 546-sat dust output in an Approval
  // Transaction). Callers pass satoshis + address.
  for (const output of outputs) {
    tx.addOutput(new bitcore.Transaction.Output({
      script: new bitcore.Script(new bitcore.Address(output.address)),
      satoshis: output.satoshis
    }))
  }

  if (changeAddress) {
    tx.change(changeAddress)
  } else if (council) {
    tx.change(council.address)
  } else {
    throw new Error('changeAddress is required when building a transaction without a council')
  }
  tx.fee(fee)

  let signed = false
  let signedBy = []
  if (Array.isArray(privKeys) && privKeys.length > 0) {
    if (council) {
      signedBy = signCouncilInputs(tx, council, privKeys)
    } else {
      tx.sign(privKeys)
      signedBy = privKeys.map((key, i) => resolvePrivateKey(key, i).publicKey.toString())
    }
    signed = tx.isFullySigned()
  }

  // `toString()` refuses to serialize an incomplete transaction, so use
  // unchecked serialization when only some council members have signed.
  const hex = signed ? tx.toString() : tx.uncheckedSerialize()

  return {
    tx,
    hex,
    txid: tx.hash,
    signed,
    signedBy,
    fee,
    network: name,
    inputs: utxos.length
  }
}

export {
  DUST_SATOSHIS,
  DEFAULT_FEE,
  normalizeUtxo,
  resolvePrivateKey,
  councilSigningKeys,
  signCouncilInputs,
  buildTransaction
}

export default { buildTransaction, normalizeUtxo }
