/*
  PS009 v2 - builder + full Update -> Approval -> validate flow tests.
*/

// npm libraries
import { assert } from 'chai'
import bitcore from '@chris.troutner/bitcore-lib-cash'

// Local libraries
import {
  buildUpdateTransaction,
  buildApprovalTransaction,
  parseUpdateRecord,
  parsePsP1Record,
  parseApprovalRecord,
  deriveCouncilAddress,
  validateApproval,
  countMultisigSignatures,
  verifyMultisigSpend
} from '../../lib/ps009v2/index.js'
import { opReturnScript } from '../../lib/ps009v2/script.js'
import * as mockData from './mocks/ps009v2-mocks.js'

function clone (obj) {
  return JSON.parse(JSON.stringify(obj))
}

// Wrap the fixture providers so a single test can override one provider
// without losing the happy-path defaults.
function withProviders (overrides) {
  return mockData.makeValidationArgs(overrides)
}

describe('#ps009v2 flow', () => {
  describe('#buildUpdateTransaction (announcement mode)', () => {
    it('should build and sign a PSP1 announcement from a council UTXO', () => {
      const announcement = mockData.announcement
      const record = parsePsP1Record(announcement)

      assert.equal(record.lokad, 'PSP1')
      assert.equal(record.poolCashAddr, mockData.POOL_CASH_ADDR)
      assert.equal(record.validFromHeight, mockData.VALID_FROM_HEIGHT)
      assert.equal(record.satsPerMb, mockData.SATS_PER_MB)
      assert.equal(announcement.mode, 'announcement')
      assert.isTrue(announcement.signed)
      assert.equal(announcement.txid, '3f1be5e7cfb8b07166d1155f69f4e399da95c54d0b7886574831ece12f71c87c')

      // vout[0] is the PSP1 OP_RETURN, vout[1] is change back to the council.
      assert.equal(announcement.tx.outputs[0].satoshis, 0)
      assert.equal(
        new bitcore.Address(announcement.tx.outputs[1].script).toString(),
        mockData.council.address
      )
    })

    it('should reject mixing Update and announcement fields', () => {
      assert.throws(() => buildUpdateTransaction({
        cid: mockData.CID,
        poolCashAddr: mockData.POOL_CASH_ADDR,
        validFromHeight: 1,
        satsPerMb: 1,
        inputs: []
      }), /not both/)
    })

    it('should reject a missing cid or missing inputs', () => {
      assert.throws(() => buildUpdateTransaction({ inputs: [] }), /cid is required/)
      assert.throws(() => buildUpdateTransaction({
        cid: mockData.CID,
        endorses: mockData.announcement.txid
      }), /inputs must be a non-empty array/)
    })
  })

  describe('#buildUpdateTransaction (Update mode)', () => {
    it('should build the Update Transaction with cid + endorses in vout[0]', () => {
      const update = mockData.updateTx
      const record = parseUpdateRecord(update)

      assert.equal(update.mode, 'update')
      assert.equal(update.txid, '843bbea60f1792da7bd1afbbb046dc14f4cbe7f6255142e0809320157387f5cd')
      assert.equal(record.cid, mockData.CID)
      assert.equal(record.endorses, mockData.announcement.txid)
      assert.equal(update.tx.outputs[0].satoshis, 0)
      assert.equal(
        new bitcore.Address(update.tx.outputs[1].script).toString(),
        mockData.updateAddress
      )
    })
  })

  describe('#buildApprovalTransaction', () => {
    it('should build a 2-of-3 Approval Transaction with the section 5 shape', () => {
      const approval = mockData.approvalTx
      const record = parseApprovalRecord(approval)

      assert.equal(record.word, 'APPROVAL')
      assert.equal(record.updateTxid, mockData.updateTx.txid)
      assert.equal(approval.txid, '47529d0051a60db6843ad070c443421b7fa65110f0dc89b7af0dfa2571dcc88d')
      assert.isTrue(approval.complete)
      assert.equal(approval.signatures, 2)

      // vout[0] OP_RETURN, vout[1] = 546 sats to the Reference Address,
      // vout[2] = change to the council P2SH address.
      assert.equal(approval.tx.outputs.length, 3)
      assert.equal(approval.tx.outputs[1].satoshis, 546)
      assert.equal(
        new bitcore.Address(approval.tx.outputs[1].script).toString(),
        mockData.REFERENCE_ADDRESS
      )
      assert.equal(
        new bitcore.Address(approval.tx.outputs[2].script).toString(),
        mockData.council.address
      )
    })

    it('should produce a partially signed AT when fewer than n keys are supplied', () => {
      const partial = buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: 'f'.repeat(64), vout: 0, satoshis: 200000 }],
        council: mockData.council,
        privKeys: [mockData.councilWifs[0]],
        referenceAddress: mockData.REFERENCE_ADDRESS
      })

      assert.isFalse(partial.complete)
      assert.isFalse(partial.signed)
      assert.equal(partial.signatures, 1)
      // A partially signed transaction must still serialize for the next signer.
      assert.isString(partial.hex)
      assert.isAbove(partial.hex.length, 0)
    })

    it('should derive the council from pubkeys when no council object is passed', () => {
      const approval = buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: 'f'.repeat(64), vout: 0, satoshis: 200000 }],
        pubkeys: mockData.councilPubKeys,
        requiredSignatures: 2,
        privKeys: [mockData.councilWifs[0], mockData.councilWifs[1]],
        referenceAddress: mockData.REFERENCE_ADDRESS
      })

      assert.equal(approval.council.address, mockData.council.address)
      assert.isTrue(approval.complete)
    })

    it('should reject a first UTXO that does not belong to the council', () => {
      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: 'f'.repeat(64), vout: 0, satoshis: 200000, script: 'a914' + '11'.repeat(20) + '87' }],
        council: mockData.council,
        referenceAddress: mockData.REFERENCE_ADDRESS
      }), /does not lock to the council/)

      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{
          txid: 'f'.repeat(64),
          vout: 0,
          satoshis: 200000,
          script: mockData.council.scriptHex,
          address: mockData.REFERENCE_ADDRESS
        }],
        council: mockData.council,
        referenceAddress: mockData.REFERENCE_ADDRESS
      }), /is not the council P2SH address/)
    })

    it('should reject missing required inputs', () => {
      assert.throws(() => buildApprovalTransaction({ referenceAddress: mockData.REFERENCE_ADDRESS }), /utxid is required/)
      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: 'f'.repeat(64), vout: 0, satoshis: 200000 }],
        council: mockData.council
      }), /referenceAddress is required/)
      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        council: mockData.council,
        referenceAddress: mockData.REFERENCE_ADDRESS
      }), /utxos \(or utxo\) is required/)
    })
  })

  describe('#multisig signatures', () => {
    it('should count the n-of-m signatures in the AT scriptSig', () => {
      const scriptSig = mockData.approvalTx.tx.inputs[0].script.toHex()
      assert.equal(countMultisigSignatures(scriptSig), 2)
      assert.equal(countMultisigSignatures('00'), 0)
      assert.equal(countMultisigSignatures(''), 0)
    })

    it('should verify the n-of-m spend with the script interpreter', () => {
      const result = verifyMultisigSpend({
        txHex: mockData.approvalTx.hex,
        inputIndex: 0,
        scriptPubKeyHex: mockData.council.scriptHex,
        satoshis: 200000
      })

      assert.isTrue(result.valid)
      assert.isNull(result.reason)
    })

    it('should reject a tampered signature', () => {
      // Flip one hex digit inside the first DER signature.
      const hex = mockData.approvalTx.hex
      const marker = '3044'
      const index = hex.indexOf(marker)
      const tampered = hex.slice(0, index + 10) + (hex[index + 10] === '0' ? '1' : '0') + hex.slice(index + 11)

      const result = verifyMultisigSpend({
        txHex: tampered,
        inputIndex: 0,
        scriptPubKeyHex: mockData.council.scriptHex,
        satoshis: 200000
      })

      assert.isFalse(result.valid)
    })

    it('should require a prevout amount for FORKID verification', () => {
      assert.throws(() => verifyMultisigSpend({
        txHex: mockData.approvalTx.hex,
        scriptPubKeyHex: mockData.council.scriptHex
      }), /satoshis/)

      const missingInput = verifyMultisigSpend({
        txHex: mockData.approvalTx.hex,
        inputIndex: 5,
        scriptPubKeyHex: mockData.council.scriptHex,
        satoshis: 200000
      })
      assert.isFalse(missingInput.valid)
      assert.equal(missingInput.reason, 'INPUT_INDEX_OUT_OF_RANGE')
    })
  })

  describe('#validateApproval - happy path', () => {
    it('should validate the full PSP1 -> UT -> AT chain', async () => {
      const result = await validateApproval(withProviders())

      assert.isTrue(result.valid, JSON.stringify(result.errors))
      assert.isEmpty(result.errors)
      assert.equal(result.atxid, mockData.approvalTx.txid)
      assert.equal(result.utxid, mockData.updateTx.txid)
      assert.equal(result.psp1Txid, mockData.announcement.txid)

      // All ten section 6 steps recorded.
      assert.deepEqual(result.checks.map(c => c.step), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

      // The epoch's operative values come from the PSP1 record on chain.
      assert.equal(result.epoch.satsPerMb, mockData.SATS_PER_MB)
      assert.equal(result.epoch.poolCashAddr, mockData.POOL_CASH_ADDR)
      assert.equal(result.epoch.validFromHeight, mockData.VALID_FROM_HEIGHT)

      // The recomputed council address is the AT's first-vin address.
      assert.equal(result.council.address, mockData.council.address)
      assert.equal(result.council.requiredSignatures, 2)
      assert.equal(result.council.n, 3)
    })

    it('should accept a later previous epoch (monotonic height)', async () => {
      const result = await validateApproval(withProviders({ prevEpochHeight: mockData.VALID_FROM_HEIGHT - 1 }))
      assert.isTrue(result.valid)
    })

    it('should accept a membership JSON whose endorses matches the UT', async () => {
      const updateData = clone(mockData.membership)
      updateData.endorses = mockData.announcement.txid

      const result = await validateApproval(withProviders({ updateData }))
      assert.isTrue(result.valid)
    })

    it('should accept a historically-held NFT via wasNftHeldBy', async () => {
      const moved = clone(mockData.nftData)
      moved[mockData.NFT_IDS[0]].holder = mockData.REFERENCE_ADDRESS

      const result = await validateApproval(withProviders({
        getNft: async (tokenId) => moved[tokenId],
        wasNftHeldBy: async ({ tokenId, address }) => tokenId === mockData.NFT_IDS[0] && address === mockData.memberAddresses[0]
      }))

      assert.isTrue(result.valid, JSON.stringify(result.errors))
    })
  })

  describe('#validateApproval - section 6 negative steps', () => {
    // ---- step 1: read the PSP1 record from the chain ----
    it('step 1: should fail when the psp1FromChain provider is missing', async () => {
      const args = withProviders()
      delete args.psp1FromChain

      const result = await validateApproval(args)
      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 1)
      assert.equal(result.errors[0].code, 'PSP1_PROVIDER_REQUIRED')
    })

    it('step 1: should fail when the chain read throws', async () => {
      const result = await validateApproval(withProviders({
        psp1FromChain: async () => { throw new Error('node unreachable') }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'PSP1_READ_FAILED')
      assert.include(result.errors[0].message, 'node unreachable')
    })

    it('step 1: should fail when the output is not a PSP1 record', async () => {
      const result = await validateApproval(withProviders({
        psp1FromChain: async () => mockData.approvalDetails
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'PSP1_MALFORMED')
    })

    it('step 1: should fail on a malformed PSP1 record (unknown version)', async () => {
      const badHex = mockData.psp1Record.scriptHex.replace('505350310101', '505350310102')

      const result = await validateApproval(withProviders({
        psp1FromChain: async () => ({
          txid: mockData.announcement.txid,
          vin: [{ address: mockData.council.address }],
          vout: [{ scriptPubKey: { hex: badHex } }]
        })
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'PSP1_UNKNOWN_VERSION')
    })

    it('step 1: should reject decoded fields with an unknown version', async () => {
      const decoded = Object.assign({}, mockData.psp1Record, {
        version: 2,
        vin: [{ address: mockData.council.address }]
      })
      delete decoded.scriptHex

      const result = await validateApproval(withProviders({
        psp1FromChain: async () => decoded
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'PSP1_UNKNOWN_VERSION')
    })

    // ---- step 2: height monotonicity ----
    it('step 2: should reject a non-increasing validFromHeight', async () => {
      const result = await validateApproval(withProviders({ prevEpochHeight: mockData.VALID_FROM_HEIGHT }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 2)
      assert.equal(result.errors[0].code, 'HEIGHT_NOT_MONOTONIC')
    })

    // ---- step 3: the Approval Transaction ----
    it('step 3: should fail when the AT can not be read', async () => {
      const result = await validateApproval(withProviders({
        getTx: async (txid) => txid === mockData.approvalTx.txid ? null : undefined
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'APPROVAL_TX_READ_FAILED')
    })

    it('step 3: should reject an AT that approves a different Update Transaction', async () => {
      const result = await validateApproval(withProviders({ utxid: mockData.OTHER_TXID }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'AT_REFERENCES_DIFFERENT_UPDATE')
    })

    it('step 3: should reject a transaction with no APPROVAL record', async () => {
      const result = await validateApproval(withProviders({
        getTx: async (txid) => {
          if (txid === mockData.approvalTx.txid) return mockData.updateDetails
          return mockData.announcementDetails.txid === txid ? mockData.announcementDetails : mockData.updateDetails
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'NOT_AN_APPROVAL_TX')
    })

    it('step 3: should reject an AT missing the 546-sat Reference Address dust output', async () => {
      const result = await validateApproval(withProviders({ referenceAddress: mockData.OTHER_TXID }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'APPROVAL_DUST_OUTPUT_INVALID')
    })

    it('step 3: should reject an AT that is not the latest APPROVAL tx', async () => {
      const newer = buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: '9'.repeat(64), vout: 0, satoshis: 200000 }],
        council: mockData.council,
        privKeys: [mockData.councilWifs[0], mockData.councilWifs[1]],
        referenceAddress: mockData.REFERENCE_ADDRESS
      })
      const newerDetails = mockData.txDetails(newer, { prevTxid: '9'.repeat(64), prevAddress: mockData.council.address, prevSatoshis: 200000 })

      const result = await validateApproval(withProviders({
        getTx: async (txid) => {
          if (txid === newer.txid) return newerDetails
          if (txid === mockData.approvalTx.txid) return mockData.approvalDetails
          if (txid === mockData.updateTx.txid) return mockData.updateDetails
          if (txid === mockData.announcement.txid) return mockData.announcementDetails
          return null
        },
        getTxHistory: async () => [
          { tx_hash: newer.txid, height: 200 },
          { tx_hash: mockData.approvalTx.txid, height: 100 }
        ]
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'NOT_LATEST_APPROVAL')
    })

    // ---- step 4: the Update Transaction and membership JSON ----
    it('step 4: should fail when the Update Transaction can not be read', async () => {
      const result = await validateApproval(withProviders({
        getTx: async (txid) => {
          if (txid === mockData.approvalTx.txid) return mockData.approvalDetails
          return null
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'UPDATE_TX_READ_FAILED')
    })

    it('step 4: should fail closed without a CID provider', async () => {
      const args = withProviders()
      delete args.getCidData

      const result = await validateApproval(args)
      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'CID_PROVIDER_REQUIRED')
    })

    it('step 4: should fail when the CID can not be fetched', async () => {
      const result = await validateApproval(withProviders({
        getCidData: async () => { throw new Error('gateway timeout') }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'CID_FETCH_FAILED')
    })

    it('step 4: should reject a malformed Update Transaction record', async () => {
      const malformed = {
        txid: mockData.updateTx.txid,
        hex: mockData.updateTx.hex,
        vin: [{ address: mockData.updateAddress }],
        vout: [{ scriptPubKey: { hex: opReturnScript([Buffer.from('{bad json', 'utf8')]) } }]
      }

      const result = await validateApproval(withProviders({
        getTx: async (txid) => {
          if (txid === mockData.updateTx.txid) return malformed
          if (txid === mockData.approvalTx.txid) return mockData.approvalDetails
          if (txid === mockData.announcement.txid) return mockData.announcementDetails
          return null
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'UPDATE_RECORD_MALFORMED')
    })

    // ---- step 5: Group Token ----
    it('step 5: should reject a different Group Token', async () => {
      const result = await validateApproval(withProviders({
        council: {
          groupTokenId: 'f'.repeat(64),
          requiredSignatures: 2
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 5)
      assert.equal(result.errors[0].code, 'GROUP_TOKEN_MISMATCH')
    })

    it('step 5: should reject a membership document with no Group Token', async () => {
      const updateData = clone(mockData.membership)
      delete updateData.groupTokenId

      const result = await validateApproval(withProviders({ updateData }))
      assert.equal(result.errors[0].code, 'GROUP_TOKEN_MISSING')
    })

    // ---- step 6: NFTs are children of the Group Token ----
    it('step 6: should reject an NFT from a different group', async () => {
      const wrongGroup = clone(mockData.nftData)
      wrongGroup[mockData.NFT_IDS[1]].groupTokenId = 'f'.repeat(64)

      const result = await validateApproval(withProviders({
        getNft: async (tokenId) => wrongGroup[tokenId]
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 6)
      assert.equal(result.errors[0].code, 'NFT_NOT_IN_GROUP')
    })

    it('step 6: should fail closed when the NFT group can not be established', async () => {
      const noGroup = clone(mockData.nftData)
      delete noGroup[mockData.NFT_IDS[0]].groupTokenId

      const result = await validateApproval(withProviders({
        getNft: async (tokenId) => noGroup[tokenId]
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'NFT_GROUP_UNKNOWN')
    })

    it('step 6: should reject a membership document with no operators', async () => {
      const updateData = clone(mockData.membership)
      updateData.nfts = []

      const result = await validateApproval(withProviders({ updateData }))
      assert.equal(result.errors[0].code, 'NO_OPERATOR_NFTS')
    })

    // ---- step 7: address derived from public key ----
    it('step 7: should reject an address that is not derived from the public key', async () => {
      const updateData = clone(mockData.membership)
      updateData.nfts[0].address = mockData.memberAddresses[1]

      const result = await validateApproval(withProviders({ updateData }))
      assert.equal(result.errors[0].step, 7)
      assert.equal(result.errors[0].code, 'ADDRESS_PUBKEY_MISMATCH')
    })

    it('step 7: should reject an entry missing its public key', async () => {
      const updateData = clone(mockData.membership)
      delete updateData.nfts[2].pubKey

      const result = await validateApproval(withProviders({ updateData }))
      assert.equal(result.errors[0].code, 'ADDRESS_PUBKEY_MISSING')
    })

    // ---- step 8: address holds the NFT ----
    it('step 8: should reject an address that does not hold the NFT', async () => {
      const moved = clone(mockData.nftData)
      moved[mockData.NFT_IDS[0]].holder = mockData.REFERENCE_ADDRESS

      const result = await validateApproval(withProviders({
        getNft: async (tokenId) => moved[tokenId]
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 8)
      assert.equal(result.errors[0].code, 'NFT_NOT_HELD')
    })

    it('step 8: should fail closed without an NFT provider', async () => {
      // Group membership is supplied in the JSON, but current NFT ownership
      // can only come from chain. Without a provider, step 8 must fail closed.
      const updateData = clone(mockData.membership)
      updateData.nfts.forEach(entry => { entry.groupTokenId = mockData.GROUP_TOKEN_ID })

      const result = await validateApproval(withProviders({ updateData, getNft: undefined }))
      assert.equal(result.errors[0].step, 8)
      assert.equal(result.errors[0].code, 'NFT_PROVIDER_REQUIRED')
    })

    // ---- step 9: multisig address + n-of-m signatures ----
    it('step 9: should reject insufficient council signatures', async () => {
      const partial = buildApprovalTransaction({
        utxid: mockData.updateTx.txid,
        utxos: [{ txid: mockData.AT_FUNDING_TXID, vout: 0, satoshis: 200000 }],
        council: mockData.council,
        privKeys: [mockData.councilWifs[0]],
        referenceAddress: mockData.REFERENCE_ADDRESS
      })
      const partialDetails = mockData.txDetails(partial, {
        prevTxid: mockData.AT_FUNDING_TXID,
        prevAddress: mockData.council.address,
        prevSatoshis: 200000
      })

      const result = await validateApproval(withProviders({
        atxid: partial.txid,
        getTx: async (txid) => {
          if (txid === partial.txid) return partialDetails
          if (txid === mockData.updateTx.txid) return mockData.updateDetails
          if (txid === mockData.announcement.txid) return mockData.announcementDetails
          return null
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 9)
      assert.equal(result.errors[0].code, 'INSUFFICIENT_SIGNATURES')
    })

    it('step 9: should reject a published council address that does not match', async () => {
      const result = await validateApproval(withProviders({
        council: {
          groupTokenId: mockData.GROUP_TOKEN_ID,
          requiredSignatures: 2,
          address: mockData.README_COUNCIL.address
        }
      }))

      assert.equal(result.errors[0].code, 'COUNCIL_ADDRESS_MISMATCH')
    })

    it('step 9: should reject a threshold mismatch', async () => {
      const updateData = clone(mockData.membership)
      updateData.requiredSignatures = 1

      const result = await validateApproval(withProviders({ updateData }))
      assert.equal(result.errors[0].code, 'THRESHOLD_MISMATCH')
    })

    it('step 9: should require a threshold', async () => {
      const updateData = clone(mockData.membership)
      delete updateData.requiredSignatures

      const result = await validateApproval(withProviders({
        council: { groupTokenId: mockData.GROUP_TOKEN_ID },
        updateData
      }))

      assert.equal(result.errors[0].code, 'THRESHOLD_MISSING')
    })

    it('step 9: should reject an AT whose first vin is not the council address', async () => {
      // Membership lists only two of the three operators with a 2-of-2
      // threshold, so the recomputed address differs from the AT's 2-of-3
      // address. The AT is still fully signed.
      const updateData = clone(mockData.membership)
      delete updateData.multisigAddr
      updateData.nfts = updateData.nfts.slice(0, 2)
      updateData.requiredSignatures = 2

      const result = await validateApproval(withProviders({
        council: { groupTokenId: mockData.GROUP_TOKEN_ID },
        updateData
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'AT_FIRST_VIN_NOT_COUNCIL')
    })

    // ---- step 10: `endorses` linkage + PS010 F9 ----
    it('step 10: should reject an endorses that names another PSP1 announcement', async () => {
      // The on-chain Update Transaction carries no `endorses`; the membership
      // JSON names a different announcement. That must be a mismatch, not a
      // conflict (nothing on chain disagrees).
      const noEndorse = buildUpdateTransaction({
        cid: mockData.CID,
        ts: mockData.UPDATE_TS,
        inputs: [{
          txid: '7'.repeat(64),
          vout: 0,
          satoshis: 50000,
          script: new bitcore.Script(mockData.updateKey.toAddress()).toHex(),
          address: mockData.updateAddress
        }],
        privKeys: [mockData.updateKey],
        changeAddress: mockData.updateAddress
      })
      const noEndorseDetails = mockData.txDetails(noEndorse, {
        prevTxid: '7'.repeat(64),
        prevAddress: mockData.updateAddress,
        prevSatoshis: 50000
      })
      const updateData = clone(mockData.membership)
      updateData.endorses = mockData.OTHER_TXID

      const result = await validateApproval(withProviders({
        updateData,
        getTx: async (txid) => {
          if (txid === mockData.updateTx.txid) return noEndorseDetails
          if (txid === mockData.approvalTx.txid) return mockData.approvalDetails
          if (txid === mockData.announcement.txid) return mockData.announcementDetails
          return null
        }
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 10)
      assert.equal(result.errors[0].code, 'ENDORSES_MISMATCH')
    })

    it('step 10: should reject conflicting on-chain and off-chain endorses fields', async () => {
      const updateData = clone(mockData.membership)
      updateData.endorses = mockData.OTHER_TXID

      const result = await validateApproval(withProviders({ updateData }))
      assert.isFalse(result.valid)

      // The on-chain UT endorses the announcement, so the membership JSON's
      // conflicting value must be reported distinctly.
      assert.equal(result.errors[0].code, 'ENDORSES_CONFLICT')
    })

    it('step 10: should reject a missing endorses field', async () => {
      const noEndorse = buildUpdateTransaction({
        cid: mockData.CID,
        ts: mockData.UPDATE_TS,
        inputs: [{
          txid: '8'.repeat(64),
          vout: 0,
          satoshis: 50000,
          script: new bitcore.Script(mockData.updateKey.toAddress()).toHex(),
          address: mockData.updateAddress
        }],
        privKeys: [mockData.updateKey],
        changeAddress: mockData.updateAddress
      })
      const noEndorseDetails = mockData.txDetails(noEndorse, {
        prevTxid: '8'.repeat(64),
        prevAddress: mockData.updateAddress,
        prevSatoshis: 50000
      })
      const updateData = clone(mockData.membership)
      delete updateData.endorses

      const result = await validateApproval(withProviders({
        updateData,
        getTx: async (txid) => {
          if (txid === noEndorse.txid) return noEndorseDetails
          if (txid === mockData.updateTx.txid) return noEndorseDetails
          if (txid === mockData.approvalTx.txid) return mockData.approvalDetails
          if (txid === mockData.announcement.txid) return mockData.announcementDetails
          return null
        }
      }))

      assert.equal(result.errors[0].code, 'ENDORSES_MISSING')
    })

    it('step 10: should reject a PSP1 announcement whose first vin is not the council (F9)', async () => {
      const wrongVin = clone(mockData.announcementDetails)
      wrongVin.vin[0].address = mockData.updateAddress

      const result = await validateApproval(withProviders({
        psp1FromChain: async () => wrongVin
      }))

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].step, 10)
      assert.equal(result.errors[0].code, 'PSP1_FIRST_VIN_NOT_COUNCIL')
      assert.include(result.errors[0].message, 'F9')
    })

    it('step 10: should fail closed when the PSP1 first vin is unknown', async () => {
      const result = await validateApproval(withProviders({
        psp1FromChain: async () => mockData.psp1Record
      }))

      assert.equal(result.errors[0].code, 'PSP1_FIRST_VIN_UNKNOWN')
    })
  })

  describe('#validateApproval - argument guards', () => {
    it('should throw without atxid, council.groupTokenId, or psp1Txid', async () => {
      try {
        await validateApproval({})
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.include(err.message, 'atxid is required')
      }

      try {
        await validateApproval({ atxid: mockData.approvalTx.txid })
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.include(err.message, 'council.groupTokenId is required')
      }

      try {
        await validateApproval({
          atxid: mockData.approvalTx.txid,
          council: { groupTokenId: mockData.GROUP_TOKEN_ID }
        })
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.include(err.message, 'psp1Txid is required')
      }
    })

    it('should derive the council address itself when council.address is omitted', async () => {
      const result = await validateApproval(withProviders({
        council: { groupTokenId: mockData.GROUP_TOKEN_ID, requiredSignatures: 2 }
      }))

      assert.isTrue(result.valid, JSON.stringify(result.errors))
      assert.equal(result.council.address, deriveCouncilAddress({
        pubkeys: mockData.councilPubKeys,
        requiredSignatures: 2
      }).address)
    })
  })
})
