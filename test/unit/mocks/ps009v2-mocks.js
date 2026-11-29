/*
  Deterministic fixtures for the PS009 v2 unit tests.

  Nothing here touches a node or a wallet: keys are derived from clearly
  test-only hex patterns, and every UTXO is fake. The fixtures build real,
  signed transactions locally so the tests can assert exact bytes, and act as
  the injected "providers" that validateApproval() expects.
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

import {
  buildApprovalTransaction,
  buildUpdateTransaction,
  deriveAddressFromPubkey,
  deriveCouncilAddress,
  encodePsP1
} from '../../../lib/ps009v2/index.js'

// Test-only private keys (hex scalars, clearly not real funds).
const COUNCIL_KEY_HEX = [
  'a1'.repeat(32),
  'b2'.repeat(32),
  'c3'.repeat(32)
]
const UPDATE_KEY_HEX = 'd4'.repeat(32)

const councilKeys = COUNCIL_KEY_HEX.map(hex => new bitcore.PrivateKey(hex))
const updateKey = new bitcore.PrivateKey(UPDATE_KEY_HEX)

const councilWifs = councilKeys.map(key => key.toWIF())
const councilPubKeys = councilKeys.map(key => key.publicKey.toString())
const updateAddress = updateKey.toAddress().toString()

// 2-of-3 deterministic council.
const council = deriveCouncilAddress({
  pubkeys: councilPubKeys,
  requiredSignatures: 2
})

// The five-key 3-of-5 council from the PS009 v1 README (also the PSF Minting
// Council fixture). Used as a spec/README cross-check vector.
const README_PUBKEYS = [
  '021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259',
  '0361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb2674',
  '03b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae91',
  '033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246',
  '024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f'
]
const README_COUNCIL = deriveCouncilAddress({
  pubkeys: README_PUBKEYS,
  requiredSignatures: 3
})

// PS010 section 4.1 registry epoch values.
const GROUP_TOKEN_ID = '8e8d90ebdb1791d58eba7acd428ff3b1e21c47fb7aba2ba3b5b815aa0fe7d6d5'
const NFT_IDS = [
  'e86164aaa06efac1d6453951f67beafe042f0bceb9312845a95355b1e93aa846',
  'da7ccbd5e24e468c9e7402489ca9148b5e76e588b73cc4aa4bbf1ca41d5808ab',
  '0ec318bede8c2f229db840a24cb63d662ad91e8e6c840e46e6a8ff2d173049ce'
]
const POOL_CASH_ADDR = 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
const VALID_FROM_HEIGHT = 920000
const SATS_PER_MB = 2000
const PREV_REGISTRY_TXID = '0'.repeat(64)
const REFERENCE_ADDRESS = 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'
const CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'
const UPDATE_TS = 1770000000000

// Fake funding UTXOs.
const COUNCIL_FUNDING_TXID = 'a'.repeat(64)
const UPDATE_FUNDING_TXID = 'b'.repeat(64)
const AT_FUNDING_TXID = 'c'.repeat(64)
const OTHER_TXID = 'd'.repeat(64)
const FAKE_APPROVAL_TXID = 'e'.repeat(64)

// ----- build the on-chain objects used by the flow tests -----

// 1. The PS010 registry announcement (PSP1), signed by the council.
const announcement = buildUpdateTransaction({
  poolCashAddr: POOL_CASH_ADDR,
  satsPerMb: SATS_PER_MB,
  validFromHeight: VALID_FROM_HEIGHT,
  prevRegistryTxid: PREV_REGISTRY_TXID,
  inputs: [{
    txid: COUNCIL_FUNDING_TXID,
    vout: 0,
    satoshis: 100000,
    script: council.scriptHex,
    address: council.address
  }],
  council,
  privKeys: [councilWifs[0], councilWifs[1]]
})

// 2. The Update Transaction (P2PKH), carrying the CID + `endorses`.
const updateTx = buildUpdateTransaction({
  cid: CID,
  endorses: announcement.txid,
  ts: UPDATE_TS,
  inputs: [{
    txid: UPDATE_FUNDING_TXID,
    vout: 1,
    satoshis: 50000,
    script: new bitcore.Script(updateKey.toAddress()).toHex(),
    address: updateAddress
  }],
  privKeys: [updateKey],
  changeAddress: updateAddress
})

// 3. The Approval Transaction (2-of-3 council signatures).
const approvalTx = buildApprovalTransaction({
  utxid: updateTx.txid,
  utxos: [{
    txid: AT_FUNDING_TXID,
    vout: 0,
    satoshis: 200000,
    script: council.scriptHex,
    address: council.address
  }],
  council,
  privKeys: [councilWifs[0], councilWifs[1]],
  referenceAddress: REFERENCE_ADDRESS
})

// The membership JSON that the Update Transaction CID resolves to.
const memberAddresses = councilPubKeys.map(pubKey => deriveAddressFromPubkey(pubKey))

const membership = {
  groupTokenId: GROUP_TOKEN_ID,
  nfts: NFT_IDS.map((tokenId, i) => ({
    tokenId,
    address: memberAddresses[i],
    pubKey: councilPubKeys[i]
  })),
  requiredSignatures: 2,
  multisigAddr: council.address
}

const nftData = {}
NFT_IDS.forEach((tokenId, i) => {
  nftData[tokenId] = {
    tokenId,
    groupTokenId: GROUP_TOKEN_ID,
    holder: memberAddresses[i]
  }
})

// ----- tx-details shaped helpers (bch-api / Fulcrum style) -----

function addressOfScript (scriptHex) {
  try {
    return new bitcore.Address(new bitcore.Script(scriptHex)).toString()
  } catch (err) {
    return null
  }
}

function txDetails (built, inObj = {}) {
  const tx = built.tx
  return {
    txid: built.txid,
    hex: built.hex,
    height: inObj.height || 100,
    vin: [{
      txid: inObj.prevTxid || OTHER_TXID,
      vout: 0,
      address: inObj.prevAddress || council.address,
      satoshis: inObj.prevSatoshis || 100000,
      scriptSig: { hex: tx.inputs[0].script.toHex() }
    }],
    vout: tx.outputs.map((output, n) => {
      const address = addressOfScript(output.script.toHex())
      return {
        n,
        satoshis: output.satoshis,
        scriptPubKey: {
          hex: output.script.toHex(),
          addresses: address ? [address] : []
        }
      }
    })
  }
}

const announcementDetails = txDetails(announcement, {
  prevTxid: COUNCIL_FUNDING_TXID,
  prevAddress: council.address,
  prevSatoshis: 100000
})
const updateDetails = txDetails(updateTx, {
  prevTxid: UPDATE_FUNDING_TXID,
  prevAddress: updateAddress,
  prevSatoshis: 50000
})
const approvalDetails = txDetails(approvalTx, {
  prevTxid: AT_FUNDING_TXID,
  prevAddress: council.address,
  prevSatoshis: 200000
})

// ----- injected providers -----

// Build the provider set validateApproval() expects. Every provider can be
// overridden per test to force a specific section 6 failure.
function makeProviders (overrides = {}) {
  const txs = {
    [announcement.txid]: announcementDetails,
    [updateTx.txid]: updateDetails,
    [approvalTx.txid]: approvalDetails
  }

  const providers = {
    psp1FromChain: async (txid) => txs[txid] || null,
    getTx: async (txid) => txs[txid] || null,
    getTxHistory: async () => [
      { tx_hash: OTHER_TXID, height: 101 },
      { tx_hash: approvalTx.txid, height: 100 }
    ],
    getCidData: async () => membership,
    getNft: async (tokenId) => nftData[tokenId] || null,
    referenceAddress: REFERENCE_ADDRESS
  }

  return Object.assign(providers, overrides)
}

// The base validateApproval() arguments for the happy path.
function makeValidationArgs (overrides = {}) {
  const args = {
    atxid: approvalTx.txid,
    utxid: updateTx.txid,
    psp1Txid: announcement.txid,
    council: {
      groupTokenId: GROUP_TOKEN_ID,
      requiredSignatures: 2,
      address: council.address
    },
    referenceAddress: REFERENCE_ADDRESS
  }

  return Object.assign(args, makeProviders(), overrides)
}

const psp1Record = encodePsP1({
  poolCashAddr: POOL_CASH_ADDR,
  satsPerMb: SATS_PER_MB,
  validFromHeight: VALID_FROM_HEIGHT,
  prevRegistryTxid: PREV_REGISTRY_TXID
})

export {
  COUNCIL_KEY_HEX,
  UPDATE_KEY_HEX,
  councilKeys,
  councilWifs,
  councilPubKeys,
  updateKey,
  updateAddress,
  council,
  README_PUBKEYS,
  README_COUNCIL,
  GROUP_TOKEN_ID,
  NFT_IDS,
  POOL_CASH_ADDR,
  VALID_FROM_HEIGHT,
  SATS_PER_MB,
  PREV_REGISTRY_TXID,
  REFERENCE_ADDRESS,
  CID,
  UPDATE_TS,
  COUNCIL_FUNDING_TXID,
  UPDATE_FUNDING_TXID,
  AT_FUNDING_TXID,
  OTHER_TXID,
  FAKE_APPROVAL_TXID,
  announcement,
  updateTx,
  approvalTx,
  memberAddresses,
  membership,
  nftData,
  announcementDetails,
  updateDetails,
  approvalDetails,
  txDetails,
  psp1Record,
  makeProviders,
  makeValidationArgs
}

export default {
  council,
  README_COUNCIL,
  announcement,
  updateTx,
  approvalTx,
  membership,
  nftData,
  psp1Record,
  makeProviders,
  makeValidationArgs
}
