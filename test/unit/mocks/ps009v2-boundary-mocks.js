/*
  Deterministic fixtures for the PS009 v2 council-boundary test vectors.

  These keys are the well-known bitcore test scalars (`11` * 32, `22` * 32, ...).
  They are test-only, hold no funds, and exist so the n-of-m council vectors
  below can be frozen as literal addresses and scripts.

  Nothing here touches a node or a wallet: every UTXO is fake and every
  transaction is built and signed locally.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import { deriveCouncilAddress } from '../../../lib/ps009v2/index.js'

// Seven test-only private keys, one per possible council seat.
const KEY_HEX = ['11', '22', '33', '44', '55', '66', '77']

const privateKeys = KEY_HEX.map(pattern => new bitcore.PrivateKey(pattern.repeat(32)))
const pubkeys = privateKeys.map(key => key.publicKey.toString())
const wifs = privateKeys.map(key => key.toWIF())

// PS009 v2 section 5 Reference Address (the same fixture the flow tests use).
const REFERENCE_ADDRESS = 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'

// Fake funding UTXOs / txids.
const COUNCIL_FUNDING_TXID = 'c'.repeat(64)
const UPDATE_TXID = 'e'.repeat(64)
const SECOND_FUNDING_TXID = '9'.repeat(64)

// Build an n-of-m council from the first m test keys.
function council (requiredSignatures, totalKeys, networkName) {
  return deriveCouncilAddress({
    pubkeys: pubkeys.slice(0, totalKeys),
    requiredSignatures,
    network: networkName
  })
}

// A council-locked UTXO the Approval Transaction can spend.
function councilUtxo (councilObj, overrides = {}) {
  return Object.assign({
    txid: COUNCIL_FUNDING_TXID,
    vout: 0,
    satoshis: 200000,
    script: councilObj.scriptHex,
    address: councilObj.address
  }, overrides)
}

// Keys for a signing round: WIFs by default, PrivateKey objects on request.
function signingKeys (indexes, useWifs = true) {
  const keys = indexes.map(index => privateKeys[index])
  return useWifs ? keys.map(key => key.toWIF()) : keys
}

// A key that is deliberately not on any of the councils above.
const outsiderKey = new bitcore.PrivateKey('f7'.repeat(32))
const outsiderPubkey = outsiderKey.publicKey.toString()
const outsiderWif = outsiderKey.toWIF()

export {
  KEY_HEX,
  privateKeys,
  pubkeys,
  wifs,
  REFERENCE_ADDRESS,
  COUNCIL_FUNDING_TXID,
  UPDATE_TXID,
  SECOND_FUNDING_TXID,
  council,
  councilUtxo,
  signingKeys,
  outsiderKey,
  outsiderPubkey,
  outsiderWif
}

export default {
  pubkeys,
  wifs,
  council,
  councilUtxo,
  signingKeys
}
