/*
  PS009 v2 - Approval Transaction (AT) codec and builder.

  PS009 v2 section 5:

    The Approval Transaction must contain two pieces of information in its
    OP_RETURN data:
      1. the word `APPROVAL`
      2. the TXID of the Update Transaction
    ... and must include a dust output (546 satoshis) in its second output
    (index 1) to a Reference Address.

  Section 5.1 example:
    OP_RETURN APPROVAL 6eaa12d2749cf15b00873551088975dd6748d9a6f867426db914735c58ad730a

  Wire encoding used here (byte-compatible with PS009 v1 readers, which
  rendered the OP_RETURN as ASCII and stripped the 2-byte script prefix plus
  the word):

    scriptPubKey = OP_RETURN (6a)
                 + push(utf8 'APPROVAL')       (08 415050524f56414c)
                 + push(utf8 <64-char txid>)   (40 <64 ASCII bytes>)

  The parser also accepts the v1 `APPROVE` word and two other encodings seen in
  the wild: a single push containing `APPROVAL` + txid ASCII, and a 32-byte raw
  txid push.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import { deriveCouncilAddress, normalizeAddress } from './council.js'
import {
  dataPushes,
  extractVout0ScriptHex,
  isOpReturn,
  opReturnScript
} from './script.js'
import {
  DUST_SATOSHIS,
  buildTransaction,
  normalizeUtxo,
  signCouncilInputs
} from './tx.js'
import { SIGHASH_ALL_FORKID, countMultisigSignatures } from './signatures.js'

const APPROVAL_WORD = 'APPROVAL'
// PS009 v1's on-chain word; accepted for read compatibility only.
const LEGACY_APPROVAL_WORD = 'APPROVE'
const APPROVAL_WORDS = [APPROVAL_WORD, LEGACY_APPROVAL_WORD]

const TXID_REGEX = /^[0-9a-fA-F]{64}$/

// Encode the Approval Transaction OP_RETURN for a given Update Transaction id.
function buildApprovalOpReturn (updateTxid) {
  if (typeof updateTxid !== 'string' || !TXID_REGEX.test(updateTxid)) {
    throw new Error('updateTxid must be a 64-character hex transaction id')
  }

  const txid = updateTxid.toLowerCase()

  const scriptHex = opReturnScript([
    Buffer.from(APPROVAL_WORD, 'utf8'),
    Buffer.from(txid, 'utf8')
  ])

  return {
    scriptHex,
    updateTxid: txid,
    word: APPROVAL_WORD,
    opReturn: `OP_RETURN ${APPROVAL_WORD} ${txid}`
  }
}

// Parse an Approval Transaction OP_RETURN.
// Returns null when vout[0] is not an approval record; throws on a malformed
// approval record.
function parseApprovalRecord (input) {
  const scriptHex = extractVout0ScriptHex(input)

  if (!isOpReturn(scriptHex)) return null

  const pushes = dataPushes(scriptHex).filter(push => push.length > 0)
  if (pushes.length === 0) return null

  let word = null
  let txid = null
  let encoding = null

  const first = pushes[0].toString('utf8')

  const matchedWord = APPROVAL_WORDS.find(candidate => first === candidate)
  if (matchedWord) {
    word = matchedWord
    if (pushes.length < 2) {
      const err = new Error('Approval Transaction OP_RETURN is missing the Update Transaction txid')
      err.code = 'ERR_APPROVAL_RECORD_MALFORMED'
      throw err
    }
    const second = pushes[1]
    if (second.length === 32) {
      // Raw txid bytes in internal byte order.
      txid = Buffer.from(second).reverse().toString('hex')
      encoding = 'push-word+raw-txid'
    } else {
      const candidate = second.toString('utf8')
      if (!TXID_REGEX.test(candidate)) {
        const err = new Error(`Approval Transaction OP_RETURN txid push is not a 64-character hex txid: ${candidate.slice(0, 80)}`)
        err.code = 'ERR_APPROVAL_RECORD_MALFORMED'
        throw err
      }
      txid = candidate.toLowerCase()
      encoding = 'push-word+ascii-txid'
    }
  } else {
    // Legacy / single-push form: 'APPROVAL<txid>' or 'APPROVAL <txid>'.
    const prefix = APPROVAL_WORDS.find(candidate => first.startsWith(candidate))
    if (!prefix) return null

    const candidate = first.slice(prefix.length).trim()
    if (!TXID_REGEX.test(candidate)) {
      const err = new Error('Approval Transaction OP_RETURN is malformed: expected APPROVAL followed by a 64-character hex txid')
      err.code = 'ERR_APPROVAL_RECORD_MALFORMED'
      throw err
    }
    word = prefix
    txid = candidate.toLowerCase()
    encoding = 'single-push'
  }

  return {
    word,
    updateTxid: txid,
    encoding,
    scriptHex,
    opReturn: `OP_RETURN ${word} ${txid}`
  }
}

/*
  Build an Approval Transaction.

  The AT spends a UTXO held by the council's P2SH multisig address and is
  signed by the supplied subset of council keys (PS009 v2 section 6 step 9:
  "the Approval Transaction's first input spends from that multisig address
  (i.e. it was signed by the n-of-m council keys)").

  Input:
    utxid             - Update Transaction txid being approved (required)
    utxos | utxo      - council UTXO(s) to spend: { txid, vout, satoshis,
                        script? }. `script` defaults to the council P2SH script.
    council           - output of deriveCouncilAddress() (optional if pubkeys +
                        requiredSignatures are given)
    pubkeys           - council public keys (used when `council` is omitted)
    requiredSignatures- n-of-m threshold (used when `council` is omitted)
    privKeys          - array of WIFs / bitcore PrivateKeys. Supply fewer than n
                        to get a partially signed transaction for multi-party
                        signing.
    referenceAddress  - Reference Address for the 546-sat vout[1] dust output
                        (required, PS009 v2 section 5)
    changeAddress     - optional; defaults to the council P2SH address
    fee               - optional miner fee in sats (default 1000)

  Output: { tx, hex, txid, signed, complete, signatures, council,
            opReturnHex, updateTxid, referenceAddress, dust }
*/
function buildApprovalTransaction (inObj = {}) {
  const {
    utxid,
    updateTxid,
    utxo,
    utxos,
    privKeys = [],
    referenceAddress,
    changeAddress,
    fee,
    network
  } = inObj

  const updateId = utxid || updateTxid

  if (typeof updateId !== 'string' || !TXID_REGEX.test(updateId)) {
    throw new Error('utxid is required (the Update Transaction txid being approved)')
  }
  if (typeof referenceAddress !== 'string' || referenceAddress.length === 0) {
    throw new Error('referenceAddress is required (PS009 v2 section 5 mandates a 546-sat dust output to the Reference Address)')
  }

  let council = inObj.council
  if (!council) {
    council = deriveCouncilAddress({
      pubkeys: inObj.pubkeys,
      requiredSignatures: inObj.requiredSignatures,
      network
    })
  } else if (!council.address || !council.scriptHex || !council.redeemScript) {
    throw new Error('council must be the output of deriveCouncilAddress()')
  }

  let councilUtxos = utxos
  if (!councilUtxos && utxo) councilUtxos = [utxo]
  if (!Array.isArray(councilUtxos) || councilUtxos.length === 0) {
    throw new Error('utxos (or utxo) is required: the council P2SH UTXO(s) the Approval Transaction spends')
  }

  // The first input must spend from the council P2SH address (section 6
  // step 9 / PS010 section 4.2). Fill in the council script when omitted, and
  // reject an explicit mismatch instead of silently signing the wrong coin.
  councilUtxos = councilUtxos.map((entry, i) => {
    const next = Object.assign({}, entry)
    if (!next.script) {
      next.script = council.scriptHex
    } else if (i === 0 && next.script.toLowerCase() !== council.scriptHex.toLowerCase()) {
      throw new Error(`utxos[0].script does not lock to the council P2SH address ${council.address}`)
    }
    if (i === 0 && next.address && normalizeAddress(next.address) !== normalizeAddress(council.address)) {
      throw new Error(`utxos[0].address (${next.address}) is not the council P2SH address ${council.address}`)
    }
    return next
  })

  const opReturn = buildApprovalOpReturn(updateId)

  const built = buildTransaction({
    opReturnScriptHex: opReturn.scriptHex,
    inputs: councilUtxos,
    outputs: [{ address: referenceAddress, satoshis: DUST_SATOSHIS }],
    privKeys,
    council,
    changeAddress: changeAddress || council.address,
    fee,
    network
  })

  const signatures = countMultisigSignatures(built.tx.inputs[0].script.toHex())
  const complete = built.signed && signatures >= council.requiredSignatures

  return {
    tx: built.tx,
    hex: built.hex,
    txid: built.txid,
    signed: built.signed,
    complete,
    signatures,
    signedBy: built.signedBy,
    signers: council.publicKeys.filter(pubkey => built.signedBy.includes(pubkey)),
    council,
    opReturnHex: opReturn.scriptHex,
    opReturn: opReturn.opReturn,
    updateTxid: opReturn.updateTxid,
    referenceAddress,
    dust: DUST_SATOSHIS,
    fee: built.fee,
    network: built.network
  }
}

// ---------------------------------------------------------------------
// Multi-round council signing
// ---------------------------------------------------------------------

/*
  PS009 v2 approves a registry epoch with an n-of-m council signature. The
  council members do not share a machine: operator A signs and hands the
  partially signed transaction to operator B, who adds their signature. This
  is the "multiple operators can sign in turn" half of buildApprovalTransaction().

  bitcore can not sign a deserialized transaction without its prevouts, and it
  drops the signatures that were already in the scriptSig when the input is
  re-associated. So this helper:

    1. recovers the signatures already present in each council input by
       verifying them against the council public keys (Sighash.verify),
    2. re-attaches the prevout script + amount to every council input, and
    3. re-adds the recovered signatures before signing the new keys.

  The result is byte-identical to building the same transaction in one shot
  with the union of the signing keys (asserted by the test vectors).

  Input:
    hex | tx          - the partially signed Approval Transaction
    council           - output of deriveCouncilAddress() (required)
    utxos | utxo      - the same council UTXOs the transaction spends
                        (required: prevout amount is needed for the BCH
                        FORKID sighash)
    privKeys          - WIFs / bitcore PrivateKeys for this signing round

  Output: { tx, hex, txid, signed, complete, signatures, signedBy, signers,
            council }

  `signedBy` lists the public keys added in this round; `signers` lists every
  key with a signature on the transaction after the round.

  Note that adding a signature changes the transaction id: on BCH the txid
  commits to the scriptSigs, so a partially signed Approval Transaction has a
  provisional txid. The txid is final only after the last signature, and it
  must be that final txid that is referenced elsewhere.
*/
function addCouncilSignatures (inObj = {}) {
  const { council, privKeys = [], utxos, utxo } = inObj

  if (!council || !Array.isArray(council.publicKeys) || council.publicKeys.length === 0) {
    throw new Error('council must be the output of deriveCouncilAddress()')
  }
  if (!council.scriptHex || !council.redeemScript) {
    throw new Error('council must be the output of deriveCouncilAddress()')
  }

  let tx = inObj.tx
  if (!tx) {
    if (typeof inObj.hex !== 'string' || inObj.hex.length === 0) {
      throw new Error('tx (bitcore Transaction) or hex (partially signed Approval Transaction) is required')
    }
    tx = new bitcore.Transaction(inObj.hex)
  }
  if (!(tx instanceof bitcore.Transaction)) {
    throw new Error('tx must be a bitcore Transaction (or pass hex)')
  }
  if (!Array.isArray(tx.inputs) || tx.inputs.length === 0) {
    throw new Error('the Approval Transaction has no inputs to sign')
  }

  let councilUtxos = utxos
  if (!councilUtxos && utxo) councilUtxos = [utxo]
  if (!Array.isArray(councilUtxos) || councilUtxos.length === 0) {
    throw new Error('utxos (or utxo) is required: prevout scripts and amounts are needed to re-sign a partially signed Approval Transaction')
  }

  councilUtxos = councilUtxos.map((entry, i) => {
    const next = Object.assign({}, entry)
    if (!next.script) next.script = council.scriptHex
    if (normalizeAddress(next.address || council.address) !== normalizeAddress(council.address) && next.address) {
      throw new Error(`utxos[${i}].address (${next.address}) is not the council P2SH address ${council.address}`)
    }
    return normalizeUtxo(next, i)
  })

  // 1. Recover existing signatures while the scriptSigs are still attached.
  const recovered = []
  const publicKeys = council.publicKeys.map(pubkey => new bitcore.PublicKey(pubkey))

  tx.inputs.forEach((input, inputIndex) => {
    const prevTxId = input.prevTxId.toString('hex')
    const outputIndex = input.outputIndex
    const match = councilUtxos.find(utxoEntry => utxoEntry.txId === prevTxId && utxoEntry.outputIndex === outputIndex)

    if (!match) {
      throw new Error(`utxos does not include the prevout for input ${inputIndex} (${prevTxId}:${outputIndex})`)
    }

    const scriptSigHex = input.script ? input.script.toHex() : ''
    if (!scriptSigHex) return

    // The redeem script is the final push; only pushes ending in the BCH
    // SIGHASH_ALL|FORKID byte are DER signatures.
    const signaturePushes = dataPushes(scriptSigHex)
      .filter(push => push.length > 8 && push[push.length - 1] === SIGHASH_ALL_FORKID)

    const satoshisBN = new bitcore.crypto.BN(match.satoshis)
    const used = new Set()

    for (const push of signaturePushes) {
      const der = push.slice(0, -1)
      const sigtype = push[push.length - 1]

      for (const publicKey of publicKeys) {
        const pubkeyHex = publicKey.toString()
        if (used.has(pubkeyHex)) continue

        let signature = null
        try {
          signature = bitcore.crypto.Signature.fromDER(der).set({ nhashtype: sigtype })
          const valid = bitcore.Transaction.Sighash.verify(
            tx,
            signature,
            publicKey,
            inputIndex,
            new bitcore.Script(council.redeemScript),
            satoshisBN
          )
          if (!valid) continue
        } catch (err) {
          continue
        }

        used.add(pubkeyHex)
        recovered.push({ inputIndex, publicKey, pubkeyHex, signature, sigtype, prevTxId, outputIndex })
        break
      }
    }
  })

  // 2. Re-attach the prevouts so bitcore can build a MultiSigScriptHashInput.
  tx.associateInputs(
    councilUtxos.map(entry => ({
      txId: entry.txId,
      outputIndex: entry.outputIndex,
      satoshis: entry.satoshis,
      script: entry.script
    })),
    publicKeys,
    council.requiredSignatures
  )

  // 3. Put the recovered signatures back before signing this round.
  for (const entry of recovered) {
    const input = tx.inputs[entry.inputIndex]
    if (input.isFullySigned()) continue

    input.addSignature(tx, new bitcore.Transaction.Signature({
      publicKey: entry.publicKey,
      prevTxId: entry.prevTxId,
      outputIndex: entry.outputIndex,
      inputIndex: entry.inputIndex,
      signature: entry.signature,
      sigtype: entry.sigtype
    }))
  }

  // 4. Sign this round, stopping at the threshold.
  const signedBy = signCouncilInputs(tx, council, privKeys)

  const signed = tx.isFullySigned()
  const hex = signed ? tx.toString() : tx.uncheckedSerialize()
  const signatures = countMultisigSignatures(tx.inputs[0].script.toHex())
  const complete = signed && signatures >= council.requiredSignatures

  const signerSet = new Set(recovered.map(entry => entry.pubkeyHex).concat(signedBy))
  const signers = council.publicKeys.filter(pubkey => signerSet.has(pubkey.toLowerCase()))

  return {
    tx,
    hex,
    txid: tx.hash,
    signed,
    complete,
    signatures,
    signedBy,
    signers,
    council
  }
}

export {
  APPROVAL_WORD,
  LEGACY_APPROVAL_WORD,
  DUST_SATOSHIS,
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildApprovalTransaction,
  addCouncilSignatures
}

export default {
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildApprovalTransaction,
  addCouncilSignatures
}
