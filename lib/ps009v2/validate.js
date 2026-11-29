/*
  PS009 v2 - validateApproval(): the section 6 validation checklist.

  A PS010 node (or any interested party) validates an approved registry epoch
  in ten steps. This module implements them, in order, reference-first:

    1. Read the PSP1 announcement under consideration from the chain
       (injected `psp1FromChain` provider - required; the validator does not
       make network calls of its own).
    2. Monotonicity of validFromHeight versus the previous epoch.
    3. Retrieve the Approval Transaction, parse its APPROVAL record, and check
       it names the Update Transaction. When a Reference Address history
       provider is supplied, the AT must also be the latest APPROVAL tx and
       carry the 546-sat dust output from section 5.
    4. Retrieve the Update Transaction, extract its CID, fetch the membership
       JSON (injected `getCidData` provider or pre-fetched `updateData`).
    5. Group Token ID matches the council's expected Group Token.
    6. Every operator NFT is a child of that Group Token.
    7. Every listed address is generated from the listed public key.
    8. Every listed address holds (or held) the listed NFT.
    9. Recompute the P2SH multisig address from the keys + published threshold,
       assert it is the AT's first-vin address, and verify the n-of-m
       signatures over the AT.
   10. Assert the Update Transaction's `endorses` field equals the PSP1
       announcement txid, and the announcement's first vin spends from the
       council P2SH address (PS010 F9).

  Failure semantics:
    - Missing/invalid *arguments* throw (programmer error).
    - Anything the spec calls a validation failure is returned as
      { valid: false, errors: [{ step, code, message }] } - never thrown - so a
      caller can log a distinguishable reason per PS010 section 7.3's spirit.
    - No network access. No wall clock. No IPFS gateway default.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import {
  deriveAddressFromPubkey,
  deriveCouncilAddress,
  addressesEqual
} from './council.js'
import { parsePsP1Record } from './psp1-codec.js'
import { parseUpdateRecord } from './update.js'
import { parseApprovalRecord } from './approval.js'
import { countMultisigSignatures, verifyMultisigSpend } from './signatures.js'
import { DUST_SATOSHIS } from './tx.js'

const TXID_REGEX = /^[0-9a-fA-F]{64}$/

function normalizeHex (value) {
  return typeof value === 'string' ? value.toLowerCase() : value
}

function makeError (step, code, message) {
  return { step, code, message }
}

function errorText (err) {
  return err && err.message ? err.message : String(err)
}

// ---------------------------------------------------------------- providers

// Accept either getTx (single tx) or getTxData (the existing repo util returns
// an array). Returns null on a miss.
async function readTx (inObj, txid) {
  const provider = inObj.getTx || inObj.getTxData
  if (typeof provider !== 'function') return null

  const raw = await provider(txid)

  if (!raw) return null
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null
    return raw[0]
  }
  if (raw.txid && Array.isArray(raw.vout)) return raw
  if (raw.txid && raw.hex && !raw.vout) return raw
  if (raw[txid]) return raw[txid]

  return raw
}

// Normalize a raw transaction (tx-details object, builder output, or hex) into
// the shape this module reads: { txid, hex, vin[], vout[] }.
function normalizeTx (raw) {
  if (!raw) return null

  let obj = raw
  if (typeof raw === 'string') obj = { hex: raw }
  if (obj.tx && obj.hex && !obj.vout) {
    obj = { txid: obj.txid, hex: obj.hex, vin: obj.vin, vout: obj.vout }
  }

  if (Array.isArray(obj.vin) && Array.isArray(obj.vout)) {
    return Object.assign({}, obj, { txid: obj.txid || obj.hash })
  }

  if (typeof obj.hex !== 'string') return obj

  let parsed
  try {
    parsed = new bitcore.Transaction(obj.hex)
  } catch (err) {
    return obj
  }

  const vin = parsed.inputs.map((input) => {
    return {
      txid: input.prevTxId ? input.prevTxId.toString('hex') : null,
      vout: input.outputIndex,
      scriptSig: { hex: input.script ? input.script.toHex() : '' }
    }
  })

  const vout = parsed.outputs.map((output, n) => {
    return {
      n,
      satoshis: output.satoshis,
      scriptPubKey: { hex: output.script.toHex() }
    }
  })

  return {
    txid: obj.txid || parsed.hash,
    hash: parsed.hash,
    hex: obj.hex,
    blockheight: obj.blockheight,
    height: obj.height,
    vin: obj.vin || vin,
    vout: obj.vout || vout
  }
}

// ------------------------------------------------------- tx field accessors

function vinAddress (vin) {
  if (!vin) return null
  if (typeof vin.address === 'string') return vin.address
  if (vin.prevout) {
    if (typeof vin.prevout.address === 'string') return vin.prevout.address
    const prevScript = vin.prevout.scriptPubKey
    if (prevScript) {
      if (Array.isArray(prevScript.addresses) && prevScript.addresses[0]) return prevScript.addresses[0]
      if (prevScript.addresses && typeof prevScript.addresses === 'string') return prevScript.addresses
      if (typeof prevScript.hex === 'string') return addressFromScriptHex(prevScript.hex)
    }
  }
  if (vin.scriptPubKey) {
    if (Array.isArray(vin.scriptPubKey.addresses) && vin.scriptPubKey.addresses[0]) return vin.scriptPubKey.addresses[0]
    if (typeof vin.scriptPubKey.hex === 'string') return addressFromScriptHex(vin.scriptPubKey.hex)
  }
  return null
}

function addressFromScriptHex (scriptHex) {
  try {
    const script = new bitcore.Script(scriptHex)
    const address = script.toAddress()
    return address ? address.toString() : null
  } catch (err) {
    return null
  }
}

function vinSatoshis (vin) {
  if (!vin) return null
  if (Number.isInteger(vin.satoshis)) return vin.satoshis
  if (Number.isFinite(vin.value)) return Math.round(vin.value * 1e8)
  if (vin.prevout) {
    if (Number.isInteger(vin.prevout.satoshis)) return vin.prevout.satoshis
    if (Number.isFinite(vin.prevout.value)) return Math.round(vin.prevout.value * 1e8)
  }
  return null
}

function vinScriptSigHex (vin) {
  if (!vin) return null
  if (vin.scriptSig) {
    if (typeof vin.scriptSig === 'string') return vin.scriptSig
    if (typeof vin.scriptSig.hex === 'string') return vin.scriptSig.hex
  }
  if (typeof vin.scriptSigHex === 'string') return vin.scriptSigHex
  return null
}

function voutSatoshis (vout) {
  if (!vout) return null
  if (Number.isInteger(vout.satoshis)) return vout.satoshis
  if (Number.isFinite(vout.value)) return Math.round(vout.value * 1e8)
  return null
}

function voutAddresses (vout) {
  if (!vout || !vout.scriptPubKey) return []
  const spk = vout.scriptPubKey
  if (Array.isArray(spk.addresses)) return spk.addresses
  if (typeof spk.addresses === 'string') return [spk.addresses]
  if (typeof spk.address === 'string') return [spk.address]
  if (typeof spk.hex === 'string') {
    const addr = addressFromScriptHex(spk.hex)
    return addr ? [addr] : []
  }
  return []
}

// -------------------------------------------------------- membership JSON

// Normalize the Update Transaction membership document. Supports the v2 shape
// ({ groupTokenId, nfts: [{ tokenId, address, pubKey }], requiredSignatures })
// and the PS009 v1 shape ({ groupId, keys: [{ nft, addr, pubKey }],
// walletObj: { publicKeys, requiredSigners, address } }).
function normalizeMembership (doc) {
  if (!doc || typeof doc !== 'object') {
    throw new Error('membership document must be a JSON object')
  }

  const groupTokenId = doc.groupTokenId || doc.groupId || doc.group || null

  let list = doc.nfts || doc.operators || doc.keys
  if (!Array.isArray(list)) list = []

  const entries = list.map((entry) => {
    return {
      tokenId: entry.tokenId || entry.nft || entry.token || entry.tokenIdHex || null,
      address: entry.address || entry.addr || null,
      pubKey: entry.pubKey || entry.pubkey || entry.publicKey || null,
      groupTokenId: entry.groupTokenId || entry.groupId || entry.group || null
    }
  })

  // v1 walletObj fallback: public keys only. Addresses are derived in step 7.
  const walletObj = doc.walletObj || {}
  if (entries.length === 0 && Array.isArray(walletObj.publicKeys)) {
    for (const pubKey of walletObj.publicKeys) {
      entries.push({ tokenId: null, address: null, pubKey, groupTokenId: null })
    }
  }

  const threshold = doc.requiredSignatures !== undefined
    ? doc.requiredSignatures
    : (doc.threshold !== undefined ? doc.threshold : walletObj.requiredSigners)

  const address = doc.multisigAddr || doc.multisigAddress || doc.address || walletObj.address || null

  return {
    groupTokenId,
    entries,
    threshold: threshold === undefined ? null : threshold,
    address,
    endorses: doc.endorses ? normalizeHex(doc.endorses) : null,
    raw: doc
  }
}

// --------------------------------------------------------------- validation

async function validateApproval (inObj = {}) {
  const atxid = inObj.atxid || inObj.approvalTxid
  const councilConfig = inObj.council || {}
  const network = inObj.network || councilConfig.network || 'mainnet'

  if (typeof atxid !== 'string' || !TXID_REGEX.test(atxid)) {
    throw new Error('atxid is required (the Approval Transaction txid to validate)')
  }
  if (typeof councilConfig.groupTokenId !== 'string' || councilConfig.groupTokenId.length === 0) {
    throw new Error('council.groupTokenId is required (the expected council Group Token ID)')
  }

  const requestedUtxid = inObj.utxid || inObj.updateTxid || null
  if (requestedUtxid && !TXID_REGEX.test(requestedUtxid)) {
    throw new Error('utxid must be a 64-character hex transaction id when supplied')
  }

  const psp1Txid = inObj.psp1Txid || (inObj.psp1 && inObj.psp1.txid) || null
  if (typeof psp1Txid !== 'string' || !TXID_REGEX.test(psp1Txid)) {
    throw new Error('psp1Txid is required (the on-chain PSP1 announcement under consideration)')
  }

  const result = {
    valid: false,
    atxid: atxid.toLowerCase(),
    psp1Txid: psp1Txid.toLowerCase(),
    utxid: requestedUtxid ? requestedUtxid.toLowerCase() : null,
    errors: [],
    checks: []
  }

  const errors = result.errors
  const checks = result.checks

  function finish () {
    result.valid = errors.length === 0
    if (result.valid) result.error = null
    else result.error = errors[0].message
    return result
  }

  // ---- step 1: read the PSP1 announcement from the chain ----------------
  if (typeof inObj.psp1FromChain !== 'function') {
    errors.push(makeError(1, 'PSP1_PROVIDER_REQUIRED',
      'psp1FromChain provider is required: the validator must read the PSP1 record from the chain'))
    return finish()
  }

  let psp1
  try {
    const raw = await inObj.psp1FromChain(psp1Txid)
    if (!raw) {
      throw new Error('psp1FromChain returned no record')
    }
    psp1 = normalizePsP1(raw, psp1Txid)
  } catch (err) {
    const code = err && err.code === 'ERR_PSP1_UNKNOWN_VERSION'
      ? 'PSP1_UNKNOWN_VERSION'
      : (err && typeof err.code === 'string' && err.code.startsWith('ERR_PSP1')
          ? 'PSP1_MALFORMED'
          : 'PSP1_READ_FAILED')
    errors.push(makeError(1, code, `Could not read the PSP1 announcement ${psp1Txid}: ${errorText(err)}`))
    return finish()
  }

  result.epoch = {
    txid: psp1.txid,
    poolCashAddr: psp1.poolCashAddr,
    satsPerMb: psp1.satsPerMb,
    validFromHeight: psp1.validFromHeight,
    prevRegistryTxid: psp1.prevRegistryTxid
  }
  checks.push({ step: 1, ok: true, code: 'PSP1_READ', details: result.epoch })

  // A supplied previous epoch must be older than the new one (monotonicity).
  let previousHeight = inObj.prevEpochHeight
  if (previousHeight === undefined && inObj.previousEpoch) {
    previousHeight = inObj.previousEpoch.validFromHeight
  }
  if (previousHeight !== undefined && previousHeight !== null) {
    if (!(psp1.validFromHeight > previousHeight)) {
      errors.push(makeError(2, 'HEIGHT_NOT_MONOTONIC',
        `PSP1 validFromHeight (${psp1.validFromHeight}) is not greater than the previous epoch height (${previousHeight})`))
      return finish()
    }
  }
  checks.push({ step: 2, ok: true, code: 'HEIGHT_MONOTONIC' })

  // ---- step 3: the Approval Transaction --------------------------------
  let atx
  try {
    atx = normalizeTx(await readTx(inObj, atxid))
  } catch (err) {
    errors.push(makeError(3, 'APPROVAL_TX_READ_FAILED', `Could not read the Approval Transaction ${atxid}: ${errorText(err)}`))
    return finish()
  }
  if (!atx) {
    errors.push(makeError(3, 'APPROVAL_TX_READ_FAILED', `Approval Transaction ${atxid} was not supplied by the getTx provider`))
    return finish()
  }

  let atRecord
  try {
    atRecord = parseApprovalRecord(atx)
  } catch (err) {
    errors.push(makeError(3, err.code || 'APPROVAL_RECORD_MALFORMED', `Malformed Approval Transaction OP_RETURN: ${errorText(err)}`))
    return finish()
  }
  if (!atRecord) {
    errors.push(makeError(3, 'NOT_AN_APPROVAL_TX', `Transaction ${atxid} has no APPROVAL record in vout[0]`))
    return finish()
  }

  const effectiveUtxid = atRecord.updateTxid
  result.utxid = effectiveUtxid

  // The AT must reference the UT we were asked to validate. When no utxid was
  // supplied, the AT's own reference is taken as authoritative (that is how a
  // walker discovers it, per section 6 step 3).
  if (requestedUtxid && atRecord.updateTxid !== requestedUtxid.toLowerCase()) {
    errors.push(makeError(3, 'AT_REFERENCES_DIFFERENT_UPDATE',
      `Approval Transaction references ${atRecord.updateTxid}, not the expected Update Transaction ${requestedUtxid}`))
    return finish()
  }

  // Section 5: the 546-sat dust output must be vout[1], to the Reference Address.
  if (inObj.referenceAddress) {
    const dustVout = atx.vout && atx.vout[1]
    const dustSats = voutSatoshis(dustVout)
    const dustAddrs = voutAddresses(dustVout)
    if (dustSats !== DUST_SATOSHIS || dustAddrs.length === 0 ||
        !addressesEqual(dustAddrs[0], inObj.referenceAddress)) {
      errors.push(makeError(3, 'APPROVAL_DUST_OUTPUT_INVALID',
        `Approval Transaction vout[1] must be ${DUST_SATOSHIS} sats to Reference Address ${inObj.referenceAddress}`))
      return finish()
    }
  }

  // Section 6 step 2: the AT must be the *latest* APPROVAL transaction in the
  // Reference Address history (only enforced when a history provider exists).
  if (typeof inObj.getTxHistory === 'function' && inObj.referenceAddress) {
    try {
      const latest = await findLatestApproval(inObj, inObj.referenceAddress)
      if (latest && latest.txid !== atxid.toLowerCase()) {
        errors.push(makeError(3, 'NOT_LATEST_APPROVAL',
          `Approval Transaction ${atxid} is not the latest APPROVAL transaction for ${inObj.referenceAddress} (latest is ${latest.txid})`))
        return finish()
      }
    } catch (err) {
      errors.push(makeError(3, 'APPROVAL_HISTORY_READ_FAILED',
        `Could not walk the Reference Address history: ${errorText(err)}`))
      return finish()
    }
  }

  checks.push({ step: 3, ok: true, code: 'APPROVAL_TX_VALID', details: { updateTxid: atRecord.updateTxid, word: atRecord.word } })

  // ---- step 4: Update Transaction, CID, membership JSON -----------------
  let utx
  try {
    utx = normalizeTx(await readTx(inObj, effectiveUtxid))
  } catch (err) {
    errors.push(makeError(4, 'UPDATE_TX_READ_FAILED', `Could not read Update Transaction ${effectiveUtxid}: ${errorText(err)}`))
    return finish()
  }
  if (!utx) {
    errors.push(makeError(4, 'UPDATE_TX_READ_FAILED', `Update Transaction ${effectiveUtxid} was not supplied by the getTx provider`))
    return finish()
  }

  let utRecord
  try {
    utRecord = parseUpdateRecord(utx)
  } catch (err) {
    errors.push(makeError(4, 'UPDATE_RECORD_MALFORMED', `Malformed Update Transaction OP_RETURN: ${errorText(err)}`))
    return finish()
  }
  if (!utRecord) {
    errors.push(makeError(4, 'NOT_AN_UPDATE_TX', `Transaction ${effectiveUtxid} has no CID record in vout[0]`))
    return finish()
  }
  if (!utRecord.cid) {
    errors.push(makeError(4, 'UPDATE_CID_MISSING', `Update Transaction ${effectiveUtxid} does not carry a CID`))
    return finish()
  }

  let updateData = inObj.updateData
  if (!updateData) {
    if (typeof inObj.getCidData !== 'function') {
      errors.push(makeError(4, 'CID_PROVIDER_REQUIRED',
        'getCidData provider (or a pre-fetched updateData object) is required to read the membership proof'))
      return finish()
    }
    try {
      updateData = await inObj.getCidData(utRecord.cid)
    } catch (err) {
      errors.push(makeError(4, 'CID_FETCH_FAILED', `Could not fetch CID ${utRecord.cid}: ${errorText(err)}`))
      return finish()
    }
    if (!updateData) {
      errors.push(makeError(4, 'CID_FETCH_FAILED', `CID gateway returned no data for ${utRecord.cid}`))
      return finish()
    }
  }

  let membership
  try {
    membership = normalizeMembership(updateData)
  } catch (err) {
    errors.push(makeError(4, 'MEMBERSHIP_MALFORMED', `Membership document is malformed: ${errorText(err)}`))
    return finish()
  }

  checks.push({ step: 4, ok: true, code: 'UPDATE_TX_VALID', details: { cid: utRecord.cid, endorses: utRecord.endorses } })

  // ---- step 5: expected Group Token -------------------------------------
  if (!membership.groupTokenId) {
    errors.push(makeError(5, 'GROUP_TOKEN_MISSING', 'Membership document does not list a Group Token ID'))
    return finish()
  }
  if (normalizeHex(membership.groupTokenId) !== normalizeHex(councilConfig.groupTokenId)) {
    errors.push(makeError(5, 'GROUP_TOKEN_MISMATCH',
      `Membership Group Token ${membership.groupTokenId} does not match the expected council Group Token ${councilConfig.groupTokenId}`))
    return finish()
  }
  checks.push({ step: 5, ok: true, code: 'GROUP_TOKEN_MATCH', details: { groupTokenId: membership.groupTokenId } })

  if (membership.entries.length === 0) {
    errors.push(makeError(6, 'NO_OPERATOR_NFTS', 'Membership document lists no operator NFTs'))
    return finish()
  }

  // ---- steps 6, 7, 8: per-operator checks -------------------------------
  const nftFetcher = typeof inObj.getNft === 'function' ? inObj.getNft : null
  const nftMap = inObj.nftData && typeof inObj.nftData === 'object' ? inObj.nftData : null

  const step6Errors = []
  const step7Errors = []
  const step8Errors = []
  const operatorPubKeys = []
  const nftProofs = []

  for (const entry of membership.entries) {
    // -- step 6: the NFT is a child of the council Group Token --
    let nft = null
    if (entry.tokenId) {
      if (nftMap && nftMap[entry.tokenId]) {
        nft = nftMap[entry.tokenId]
      } else if (nftFetcher) {
        try {
          nft = await nftFetcher(entry.tokenId)
        } catch (err) {
          step6Errors.push(makeError(6, 'NFT_READ_FAILED',
            `Could not read NFT ${entry.tokenId}: ${errorText(err)}`))
        }
      }
    }

    const nftGroup = (nft && (nft.groupTokenId || nft.groupId || nft.group)) || entry.groupTokenId
    if (!entry.tokenId) {
      step6Errors.push(makeError(6, 'NFT_TOKEN_ID_MISSING', 'Membership entry is missing an operator NFT token ID'))
    } else if (!nftGroup) {
      step6Errors.push(makeError(6, 'NFT_GROUP_UNKNOWN',
        `Could not establish the Group Token of NFT ${entry.tokenId} (no getNft provider or group field)`))
    } else if (normalizeHex(nftGroup) !== normalizeHex(councilConfig.groupTokenId)) {
      step6Errors.push(makeError(6, 'NFT_NOT_IN_GROUP',
        `NFT ${entry.tokenId} belongs to Group Token ${nftGroup}, not ${councilConfig.groupTokenId}`))
    }

    // -- step 7: the address is derived from the public key --
    if (!entry.address || !entry.pubKey) {
      step7Errors.push(makeError(7, 'ADDRESS_PUBKEY_MISSING',
        'Membership entry must list both an address and a public key'))
    } else {
      let derived
      try {
        derived = deriveAddressFromPubkey(entry.pubKey, { network })
      } catch (err) {
        step7Errors.push(makeError(7, 'INVALID_PUBKEY',
          `Membership entry has an invalid public key (${entry.pubKey}): ${errorText(err)}`))
      }
      if (derived && !addressesEqual(derived, entry.address)) {
        step7Errors.push(makeError(7, 'ADDRESS_PUBKEY_MISMATCH',
          `Listed address ${entry.address} is not derived from public key ${entry.pubKey} (expected ${derived})`))
      }
      if (derived) operatorPubKeys.push(entry.pubKey)
    }

    // -- step 8: the address holds the NFT --
    if (!entry.tokenId) {
      step8Errors.push(makeError(8, 'NFT_TOKEN_ID_MISSING', 'Membership entry is missing an operator NFT token ID'))
    } else if (!nft && !nftFetcher && !nftMap) {
      step8Errors.push(makeError(8, 'NFT_PROVIDER_REQUIRED',
        'getNft provider is required to verify that each address holds its NFT'))
    } else if (!nft) {
      step8Errors.push(makeError(8, 'NFT_READ_FAILED', `Could not read NFT ${entry.tokenId}`))
    } else {
      const holder = nft.holder || nft.address || nft.nftHolder
      let held = Boolean(holder) && Boolean(entry.address) && addressesEqual(holder, entry.address)

      if (!held && typeof inObj.wasNftHeldBy === 'function' && entry.address) {
        try {
          held = Boolean(await inObj.wasNftHeldBy({ tokenId: entry.tokenId, address: entry.address }))
        } catch (err) {
          held = false
        }
      }

      if (!held) {
        step8Errors.push(makeError(8, 'NFT_NOT_HELD',
          `Address ${entry.address} does not hold NFT ${entry.tokenId} (current holder: ${holder || 'unknown'})`))
      } else {
        nftProofs.push({ tokenId: entry.tokenId, address: entry.address, holder: holder || entry.address })
      }
    }
  }

  if (step6Errors.length > 0) {
    errors.push.apply(errors, step6Errors)
    return finish()
  }
  checks.push({ step: 6, ok: true, code: 'NFTS_IN_GROUP' })

  if (step7Errors.length > 0) {
    errors.push.apply(errors, step7Errors)
    return finish()
  }
  checks.push({ step: 7, ok: true, code: 'ADDRESSES_MATCH_PUBKEYS' })

  if (step8Errors.length > 0) {
    errors.push.apply(errors, step8Errors)
    return finish()
  }
  checks.push({ step: 8, ok: true, code: 'NFTS_HELD', details: nftProofs })

  // ---- step 9: P2SH multisig + n-of-m signatures -----------------------
  let threshold = councilConfig.requiredSignatures
  if (threshold === undefined || threshold === null) threshold = membership.threshold
  if (threshold === undefined || threshold === null) {
    errors.push(makeError(9, 'THRESHOLD_MISSING',
      'The council n-of-m threshold is required (council.requiredSignatures or the membership document)'))
    return finish()
  }
  if (councilConfig.requiredSignatures !== undefined && membership.threshold !== null &&
      membership.threshold !== councilConfig.requiredSignatures) {
    errors.push(makeError(9, 'THRESHOLD_MISMATCH',
      `Membership threshold (${membership.threshold}) does not match the published council threshold (${councilConfig.requiredSignatures})`))
    return finish()
  }

  let derivedCouncil
  try {
    derivedCouncil = deriveCouncilAddress({
      pubkeys: operatorPubKeys,
      requiredSignatures: threshold,
      network
    })
  } catch (err) {
    errors.push(makeError(9, 'COUNCIL_DERIVATION_FAILED', `Could not derive the council multisig address: ${errorText(err)}`))
    return finish()
  }

  result.council = {
    address: derivedCouncil.address,
    scriptHex: derivedCouncil.scriptHex,
    redeemScript: derivedCouncil.redeemScript,
    publicKeys: derivedCouncil.publicKeys,
    requiredSignatures: derivedCouncil.requiredSignatures,
    n: derivedCouncil.n
  }

  if (councilConfig.address && !addressesEqual(councilConfig.address, derivedCouncil.address)) {
    errors.push(makeError(9, 'COUNCIL_ADDRESS_MISMATCH',
      `Recomputed council address ${derivedCouncil.address} does not match the published council address ${councilConfig.address}`))
    return finish()
  }

  if (membership.address && !addressesEqual(membership.address, derivedCouncil.address)) {
    errors.push(makeError(9, 'MULTISIG_ADDRESS_MISMATCH',
      `Membership document multisig address ${membership.address} does not match the recomputed address ${derivedCouncil.address}`))
    return finish()
  }

  const atFirstVin = atx.vin && atx.vin[0]
  if (!atFirstVin) {
    errors.push(makeError(9, 'AT_FIRST_VIN_MISSING', 'Approval Transaction has no inputs'))
    return finish()
  }

  const atFirstVinAddress = vinAddress(atFirstVin)
  if (!atFirstVinAddress) {
    errors.push(makeError(9, 'AT_FIRST_VIN_UNKNOWN',
      'Could not determine the prevout address of the Approval Transaction\'s first input'))
    return finish()
  }
  if (!addressesEqual(atFirstVinAddress, derivedCouncil.address)) {
    errors.push(makeError(9, 'AT_FIRST_VIN_NOT_COUNCIL',
      `Approval Transaction first input spends from ${atFirstVinAddress}, not the council address ${derivedCouncil.address}`))
    return finish()
  }

  const scriptSigHex = vinScriptSigHex(atFirstVin)
  const signatures = countMultisigSignatures(scriptSigHex)
  if (signatures < derivedCouncil.requiredSignatures) {
    errors.push(makeError(9, 'INSUFFICIENT_SIGNATURES',
      `Approval Transaction has ${signatures} signature(s); ${derivedCouncil.requiredSignatures}-of-${derivedCouncil.n} are required`))
    return finish()
  }

  // Cryptographic verification of the n-of-m spend, when the tx hex and
  // prevout amount are available.
  if (atx.hex) {
    const satoshis = vinSatoshis(atFirstVin)
    if (satoshis) {
      const verification = verifyMultisigSpend({
        txHex: atx.hex,
        inputIndex: 0,
        scriptPubKeyHex: derivedCouncil.scriptHex,
        satoshis
      })
      if (!verification.valid) {
        errors.push(makeError(9, 'INVALID_SIGNATURES',
          `Approval Transaction multisig spend failed script verification (${verification.reason}${verification.error ? ': ' + verification.error : ''})`))
        return finish()
      }
    }
  }

  checks.push({
    step: 9,
    ok: true,
    code: 'MULTISIG_SPEND_VALID',
    details: {
      councilAddress: derivedCouncil.address,
      requiredSignatures: derivedCouncil.requiredSignatures,
      signatures
    }
  })

  // ---- step 10: `endorses` binds the UT to this PSP1 announcement ------
  const onChainEndorses = utRecord.endorses ? normalizeHex(utRecord.endorses) : null
  const offChainEndorses = membership.endorses ? normalizeHex(membership.endorses) : null

  if (onChainEndorses && offChainEndorses && onChainEndorses !== offChainEndorses) {
    errors.push(makeError(10, 'ENDORSES_CONFLICT',
      `Update Transaction endorses ${onChainEndorses} but the membership JSON endorses ${offChainEndorses}`))
    return finish()
  }

  const endorses = onChainEndorses || offChainEndorses
  if (!endorses) {
    errors.push(makeError(10, 'ENDORSES_MISSING',
      'Update Transaction does not carry an `endorses` field naming the PSP1 announcement'))
    return finish()
  }
  if (endorses !== result.psp1Txid) {
    errors.push(makeError(10, 'ENDORSES_MISMATCH',
      `Update Transaction endorses ${endorses}, but the PSP1 announcement under consideration is ${result.psp1Txid} (PS010 F9)`))
    return finish()
  }

  // PS010 section 4.2 / F9: the announcement itself must spend from the
  // council's P2SH address in its first vin.
  const psp1FirstVin = psp1.vin && psp1.vin[0]
  if (!psp1FirstVin) {
    errors.push(makeError(10, 'PSP1_FIRST_VIN_UNKNOWN',
      'Could not determine the PSP1 announcement\'s first input address (PS010 F9)'))
    return finish()
  }
  const psp1FirstVinAddress = vinAddress(psp1FirstVin)
  if (!psp1FirstVinAddress) {
    errors.push(makeError(10, 'PSP1_FIRST_VIN_UNKNOWN',
      'Could not determine the PSP1 announcement\'s first input address (PS010 F9)'))
    return finish()
  }
  if (!addressesEqual(psp1FirstVinAddress, derivedCouncil.address)) {
    errors.push(makeError(10, 'PSP1_FIRST_VIN_NOT_COUNCIL',
      `PSP1 announcement first input spends from ${psp1FirstVinAddress}, not the council address ${derivedCouncil.address} (PS010 F9)`))
    return finish()
  }

  checks.push({ step: 10, ok: true, code: 'ENDORSES_LINKED', details: { endorses, psp1Txid: result.psp1Txid } })

  return finish()
}

// --------------------------------------------------------------- helpers

// Normalize the psp1FromChain provider's return value into a PSP1 record with
// txid + vin attached.
function normalizePsP1 (raw, expectedTxid) {
  let record

  if (raw && typeof raw.scriptHex === 'string') {
    // The provider supplied the raw OP_RETURN bytes: the bytes are
    // authoritative, not any decoded fields alongside them.
    record = parsePsP1Record(raw.scriptHex)
    if (!record) {
      const err = new Error('scriptHex is not a PSP1 registry record')
      err.code = 'ERR_PSP1_MALFORMED'
      throw err
    }
  } else if (raw && raw.lokad === 'PSP1' && typeof raw.poolCashAddr === 'string') {
    if (raw.version !== undefined && raw.version !== 1) {
      const err = new Error(`Unknown PSP1 version: ${raw.version}`)
      err.code = 'ERR_PSP1_UNKNOWN_VERSION'
      throw err
    }
    record = Object.assign({}, raw, { version: 1 })
    if (raw.validFromHeight === undefined || raw.satsPerMb === undefined) {
      const err = new Error('PSP1 record is missing validFromHeight or satsPerMb')
      err.code = 'ERR_PSP1_MALFORMED'
      throw err
    }
  } else {
    // A transaction object, builder output, or raw script hex.
    record = parsePsP1Record(raw)
    if (!record) {
      const err = new Error('vout[0] is not a PSP1 registry record')
      err.code = 'ERR_PSP1_MALFORMED'
      throw err
    }
  }

  const tx = normalizeTx(raw)
  const txid = (raw && raw.txid) || (tx && tx.txid) || expectedTxid

  record.txid = normalizeHex(txid)
  record.vin = (raw && raw.vin) || (tx && tx.vin) || record.vin || null

  return record
}

// Walk the Reference Address history (descending by height) and return the
// first transaction whose vout[0] carries an APPROVAL record.
async function findLatestApproval (inObj, referenceAddress) {
  const history = await inObj.getTxHistory(referenceAddress)
  if (!Array.isArray(history)) return null

  const sorted = history.slice().sort((a, b) => {
    const ha = typeof a.height === 'number' ? a.height : -1
    const hb = typeof b.height === 'number' ? b.height : -1
    return hb - ha
  })

  for (const entry of sorted) {
    const txid = entry.tx_hash || entry.txid || entry.hash
    if (!txid) continue

    const tx = normalizeTx(await readTx(inObj, txid))
    if (!tx) continue

    let record
    try {
      record = parseApprovalRecord(tx)
    } catch (err) {
      continue
    }
    if (record) {
      return { txid: txid.toLowerCase(), record, tx }
    }
  }

  return null
}

export {
  validateApproval,
  normalizeMembership,
  normalizeTx,
  vinAddress,
  vinSatoshis,
  findLatestApproval
}

export default { validateApproval }
