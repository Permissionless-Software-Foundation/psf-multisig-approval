/*
  PS009 v2 - spec byte-layout vectors.

  Every expected value here is either lifted from the PS009 v2 / PS010 specs or
  is a fixed output of this reference implementation, asserted byte-for-byte so
  that an accidental wire-format change fails loudly.
*/

// npm libraries
import { assert } from 'chai'
import bitcore from '@chris.troutner/bitcore-lib-cash'

// Local libraries
import {
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  normalizeAddress,
  addressesEqual,
  encodePsP1,
  parsePsP1Record,
  isPsP1Record,
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildUpdateOpReturn,
  parseUpdateRecord
} from '../../lib/ps009v2/index.js'
import { opReturnScript } from '../../lib/ps009v2/script.js'
import * as mockData from './mocks/ps009v2-mocks.js'

// PS010 section 4.1 fixture: genesis announcement.
const PSP1_GENESIS_HEX = '6a0450535031010136626974636f696e636173683a707a7970646633777638397a7937356d766a6a346165746e36336e71387363336375666d6e6b7a7a6a7108c0090e000000000008d007000000000000200000000000000000000000000000000000000000000000000000000000000000'

// PS010 section 4.1 fixture with a non-genesis prevRegistryTxid. The display
// txid f8ea1fcd...4565f must be reversed into internal byte order on the wire.
const PSP1_CHAINED_HEX = '6a0450535031010136626974636f696e636173683a707a7970646633777638397a7937356d766a6a346165746e36336e71387363336375666d6e6b7a7a6a7108c0090e000000000008d007000000000000205ff64d25931d320d358bc3dc5f3dacd5f3634f6a1c25c662fdad8144cd1feaf8'
const CHAINED_PREV_TXID = 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f'

// PS009 v2 section 5.1 example: OP_RETURN APPROVAL 6eaa12d2...730a
const APPROVAL_TXID = '6eaa12d2749cf15b00873551088975dd6748d9a6f867426db914735c58ad730a'
const APPROVAL_OP_RETURN_HEX = '6a08415050524f56414c4036656161313264323734396366313562303038373335353130383839373564643637343864396136663836373432366462393134373335633538616437333061'

// PS009 v2 section 4.1 example Update Transaction OP_RETURN.
const UPDATE_CID = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'
const UPDATE_JSON = `{"cid":"${UPDATE_CID}","endorses":"${APPROVAL_TXID}","ts":1770000000000}`
const UPDATE_OP_RETURN_HEX = '6a4ca67b22636964223a2262616679626569676479727a74357366703775646d37687537367568377932366e6633656675796c71616266336f636c67747179353566627a6469222c22656e646f72736573223a2236656161313264323734396366313562303038373335353130383839373564643637343864396136663836373432366462393134373335633538616437333061222c227473223a313737303030303030303030307d'

// A real PS009 v1 Update Transaction OP_RETURN (from the repo's own fixtures):
// OP_RETURN OP_0 OP_PUSHDATA1 <88-byte JSON>.
const V1_UPDATE_OP_RETURN_HEX = '6a004c587b22636964223a226261667962656962356436733674337471346c687770326f63767a377932777334637a676b726d686c687635793561657968366271726d73787869222c227473223a313637363536303234373136387d'
const V1_UPDATE_CID = 'bafybeib5d6s6t3tq4lhwp2ocvz7y2ws4czgkrmhlhv5y5aeyh6bqrmsxxi'

describe('#ps009v2 spec vectors', () => {
  describe('#deriveCouncilAddress', () => {
    it('should reproduce the README 3-of-5 council address and script byte-for-byte', () => {
      const result = mockData.README_COUNCIL

      assert.equal(result.address, 'bitcoincash:pqntzt6wcp38h8ud68wjnwh437uek76lhvhlwcm4fj')
      assert.equal(result.scriptHex, 'a91426b12f4ec0627b9f8dd1dd29baf58fb99b7b5fbb87')
      assert.equal(result.redeemScript, '5321021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d25921024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f21033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246210361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb26742103b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae9155ae')
      assert.equal(result.requiredSignatures, 3)
      assert.equal(result.n, 5)
    })

    it('should sort public keys lexicographically before derivation', () => {
      const result = mockData.README_COUNCIL

      assert.deepEqual(result.publicKeys, mockData.README_PUBKEYS.slice().sort())

      // Same address regardless of the order the operator keys are supplied in.
      const reversed = deriveCouncilAddress({
        pubkeys: mockData.README_PUBKEYS.slice().reverse(),
        requiredSignatures: 3
      })
      assert.equal(reversed.address, result.address)
      assert.equal(reversed.scriptHex, result.scriptHex)
      assert.equal(reversed.redeemScript, result.redeemScript)
    })

    it('should default the threshold to 50% + 1 like PS009 v1', () => {
      const result = deriveCouncilAddress({ pubkeys: mockData.README_PUBKEYS })
      assert.equal(result.requiredSignatures, 3)
      assert.equal(result.n, 5)
    })

    it('should derive a deterministic 2-of-3 council fixture', () => {
      const result = mockData.council

      assert.equal(result.address, 'bitcoincash:pze4t4mxj0k66hxnn664p3m4ak9hmhdlmgw787kmw9')
      assert.equal(result.scriptHex, 'a914b355d76693edad5cd39eb550c775ed8b7dddbfda87')
      assert.equal(result.requiredSignatures, 2)
      assert.equal(result.redeemScript.slice(0, 2), '52')
      assert.equal(result.redeemScript.slice(-2), 'ae')
    })

    it('should derive a testnet council address', () => {
      const result = deriveCouncilAddress({
        pubkeys: mockData.councilPubKeys,
        requiredSignatures: 2,
        network: 'testnet'
      })

      assert.match(result.address, /^bchtest:p/)
      assert.equal(result.network, 'testnet')
    })

    it('should throw on missing, invalid, duplicate, or uncompressed pubkeys', () => {
      assert.throws(() => deriveCouncilAddress({}), /pubkeys must be a non-empty array/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: [] }), /pubkeys must be a non-empty array/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: ['zz'] }), /compressed public key/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: [mockData.councilPubKeys[0], mockData.councilPubKeys[0]] }), /Duplicate public key/)
      const uncompressed = '04' + '11'.repeat(64)
      assert.throws(() => deriveCouncilAddress({ pubkeys: [uncompressed] }), /compressed public key/)
    })

    it('should throw on an invalid threshold', () => {
      assert.throws(() => deriveCouncilAddress({ pubkeys: mockData.councilPubKeys, requiredSignatures: 0 }), /at least 1/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: mockData.councilPubKeys, requiredSignatures: 4 }), /can not exceed/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: mockData.councilPubKeys, requiredSignatures: 1.5 }), /must be an integer/)
    })

    it('should derive a P2PKH address from a public key (README vector)', () => {
      assert.equal(
        deriveAddressFromPubkey('021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259'),
        'bitcoincash:qz4zsa22glal5c4jqm748xge657gwuw2d5t9nvg64p'
      )
    })

    it('should normalize token-aware and mixed-case addresses', () => {
      const address = 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'
      assert.equal(normalizeAddress('simpleledger:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'), address)
      assert.isTrue(addressesEqual(address.toUpperCase(), address))
      assert.isFalse(addressesEqual(address, mockData.council.address))
    })
  })

  describe('#PSP1 codec (PS010 section 4.1)', () => {
    it('should encode the genesis PSP1 record byte-for-byte', () => {
      const record = encodePsP1({
        poolCashAddr: mockData.POOL_CASH_ADDR,
        validFromHeight: mockData.VALID_FROM_HEIGHT,
        satsPerMb: mockData.SATS_PER_MB,
        prevRegistryTxid: mockData.PREV_REGISTRY_TXID
      })

      assert.equal(record.scriptHex, PSP1_GENESIS_HEX)
    })

    it('should encode the chained record with prevRegistryTxid in internal byte order', () => {
      const record = encodePsP1({
        poolCashAddr: mockData.POOL_CASH_ADDR,
        validFromHeight: mockData.VALID_FROM_HEIGHT,
        satsPerMb: mockData.SATS_PER_MB,
        prevRegistryTxid: CHAINED_PREV_TXID
      })

      assert.equal(record.scriptHex, PSP1_CHAINED_HEX)
      // The wire bytes are the reverse of the displayed txid.
      assert.equal(
        record.scriptHex.slice(-64),
        Buffer.from(CHAINED_PREV_TXID, 'hex').reverse().toString('hex')
      )
    })

    it('should parse both fixtures back to the same fields', () => {
      for (const fixture of [
        { hex: PSP1_GENESIS_HEX, prev: mockData.PREV_REGISTRY_TXID },
        { hex: PSP1_CHAINED_HEX, prev: CHAINED_PREV_TXID }
      ]) {
        const record = parsePsP1Record(fixture.hex)

        assert.equal(record.lokad, 'PSP1')
        assert.equal(record.version, 1)
        assert.equal(record.poolCashAddr, mockData.POOL_CASH_ADDR)
        assert.equal(record.validFromHeight, mockData.VALID_FROM_HEIGHT)
        assert.equal(record.satsPerMb, mockData.SATS_PER_MB)
        assert.equal(record.prevRegistryTxid, fixture.prev)
      }
    })

    it('should detect PSP1 with the 6a0450535031 prefix', () => {
      assert.isTrue(isPsP1Record(PSP1_GENESIS_HEX))
      assert.isFalse(isPsP1Record('6a0400510000'))
      assert.isFalse(isPsP1Record('76a914' + '00'.repeat(20) + '88ac'))
    })

    it('should parse a PSP1 record from a transaction object and from ASM', () => {
      const fromTx = parsePsP1Record({
        txid: mockData.announcement.txid,
        vout: [{ scriptPubKey: { hex: PSP1_GENESIS_HEX } }]
      })
      assert.equal(fromTx.validFromHeight, mockData.VALID_FROM_HEIGHT)

      const asm = new bitcore.Script(PSP1_GENESIS_HEX).toASM()
      const fromAsm = parsePsP1Record(asm)
      assert.equal(fromAsm.poolCashAddr, mockData.POOL_CASH_ADDR)
    })

    it('should return null for non-PSP1 outputs', () => {
      assert.isNull(parsePsP1Record('6a0400510000'))
      assert.isNull(parsePsP1Record('76a914' + '00'.repeat(20) + '88ac'))
      assert.isNull(parsePsP1Record('6a'))
    })

    it('should reject an unknown PSP1 version', () => {
      const version2 = PSP1_GENESIS_HEX.replace('505350310101', '505350310102')

      try {
        parsePsP1Record(version2)
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.equal(err.code, 'ERR_PSP1_UNKNOWN_VERSION')
      }
    })

    it('should reject a truncated validFromHeight (PS010 requires 8 bytes)', () => {
      const bad = opReturnScript([
        Buffer.from('50535031', 'hex'),
        Buffer.from([1]),
        Buffer.from(mockData.POOL_CASH_ADDR, 'utf8'),
        Buffer.from('c0090e00', 'hex'),
        Buffer.from('d007000000000000', 'hex'),
        Buffer.alloc(32)
      ])

      try {
        parsePsP1Record(bad)
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.equal(err.code, 'ERR_PSP1_MALFORMED')
        assert.include(err.message, 'validFromHeight')
      }
    })

    it('should reject a truncated push instead of truncating it', () => {
      try {
        parsePsP1Record(PSP1_GENESIS_HEX.slice(0, 200))
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.equal(err.code, 'ERR_PSP1_MALFORMED')
      }
    })

    it('should reject a poolCashAddr without the network prefix', () => {
      const bad = opReturnScript([
        Buffer.from('50535031', 'hex'),
        Buffer.from([1]),
        Buffer.from('pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq', 'utf8'),
        Buffer.from('c0090e0000000000', 'hex'),
        Buffer.from('d007000000000000', 'hex'),
        Buffer.alloc(32)
      ])

      try {
        parsePsP1Record(bad)
        assert.fail('Unexpected code path')
      } catch (err) {
        assert.equal(err.code, 'ERR_PSP1_MALFORMED')
      }
    })

    it('should throw on encode with a missing prefix or bad uint64', () => {
      assert.throws(() => encodePsP1({
        poolCashAddr: 'pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
        validFromHeight: 1,
        satsPerMb: 1
      }), /must start with/)

      assert.throws(() => encodePsP1({
        poolCashAddr: mockData.POOL_CASH_ADDR,
        validFromHeight: 1.5,
        satsPerMb: 1
      }), /validFromHeight/)

      assert.throws(() => encodePsP1({
        poolCashAddr: mockData.POOL_CASH_ADDR,
        validFromHeight: 1,
        satsPerMb: -1
      }), /satsPerMb/)
    })
  })

  describe('#Approval Transaction codec (section 5.1)', () => {
    it('should encode the section 5.1 example byte-for-byte', () => {
      const record = buildApprovalOpReturn(APPROVAL_TXID)

      assert.equal(record.scriptHex, APPROVAL_OP_RETURN_HEX)
      assert.equal(record.updateTxid, APPROVAL_TXID)
      assert.equal(record.opReturn, `OP_RETURN APPROVAL ${APPROVAL_TXID}`)
    })

    it('should parse the section 5.1 example', () => {
      const record = parseApprovalRecord(APPROVAL_OP_RETURN_HEX)

      assert.equal(record.word, 'APPROVAL')
      assert.equal(record.updateTxid, APPROVAL_TXID)
      assert.equal(record.encoding, 'push-word+ascii-txid')
      const asm = new bitcore.Script(APPROVAL_OP_RETURN_HEX).toASM()
      assert.equal(parseApprovalRecord(asm).updateTxid, APPROVAL_TXID)
    })

    it('should parse a PS009 v1 APPROVE record (two pushes, ASCII txid)', () => {
      const legacy = opReturnScript([
        Buffer.from('APPROVE', 'utf8'),
        Buffer.from(APPROVAL_TXID, 'utf8')
      ])
      const record = parseApprovalRecord(legacy)

      assert.equal(record.word, 'APPROVE')
      assert.equal(record.updateTxid, APPROVAL_TXID)
    })

    it('should parse a single-push legacy record and a raw-txid record', () => {
      const singlePush = opReturnScript([Buffer.from(`APPROVAL ${APPROVAL_TXID}`, 'utf8')])
      assert.equal(parseApprovalRecord(singlePush).updateTxid, APPROVAL_TXID)

      const rawTxid = opReturnScript([
        Buffer.from('APPROVAL', 'utf8'),
        Buffer.from(APPROVAL_TXID, 'hex').reverse()
      ])
      assert.equal(parseApprovalRecord(rawTxid).updateTxid, APPROVAL_TXID)
    })

    it('should return null for non-approval outputs', () => {
      assert.isNull(parseApprovalRecord('6a0400510000'))
      assert.isNull(parseApprovalRecord('6a'))
    })

    it('should throw on a malformed approval record', () => {
      const missingTxid = opReturnScript([Buffer.from('APPROVAL', 'utf8')])
      const shortTxid = opReturnScript([
        Buffer.from('APPROVAL', 'utf8'),
        Buffer.from('abcd', 'utf8')
      ])

      for (const script of [missingTxid, shortTxid]) {
        try {
          parseApprovalRecord(script)
          assert.fail('Unexpected code path')
        } catch (err) {
          assert.equal(err.code, 'ERR_APPROVAL_RECORD_MALFORMED')
        }
      }
    })
  })

  describe('#Update Transaction codec (section 4.1)', () => {
    it('should encode the section 4.1 JSON example byte-for-byte', () => {
      const record = buildUpdateOpReturn({
        cid: UPDATE_CID,
        endorses: APPROVAL_TXID,
        ts: 1770000000000
      })

      assert.equal(record.json, UPDATE_JSON)
      assert.equal(record.scriptHex, UPDATE_OP_RETURN_HEX)
    })

    it('should parse the section 4.1 JSON example', () => {
      const record = parseUpdateRecord(UPDATE_OP_RETURN_HEX)

      assert.equal(record.mode, 'json')
      assert.equal(record.cid, UPDATE_CID)
      assert.equal(record.endorses, APPROVAL_TXID)
      assert.equal(record.ts, 1770000000000)
    })

    it('should parse the PS009 v1 Update Transaction fixture (OP_0 + OP_PUSHDATA1 JSON)', () => {
      const record = parseUpdateRecord(V1_UPDATE_OP_RETURN_HEX)

      assert.equal(record.mode, 'json')
      assert.equal(record.cid, V1_UPDATE_CID)
      assert.equal(record.ts, 1676560247168)
      assert.isNull(record.endorses)
    })

    it('should parse a bare-CID Update Transaction', () => {
      const record = parseUpdateRecord(opReturnScript([Buffer.from(V1_UPDATE_CID, 'utf8')]))

      assert.equal(record.mode, 'cid')
      assert.equal(record.cid, V1_UPDATE_CID)
    })

    it('should return null for non-OP_RETURN / empty outputs', () => {
      assert.isNull(parseUpdateRecord('76a914' + '00'.repeat(20) + '88ac'))
      assert.isNull(parseUpdateRecord('6a'))
    })

    it('should throw on malformed JSON or a missing cid', () => {
      const badJson = opReturnScript([Buffer.from('{not json', 'utf8')])
      const noCid = opReturnScript([Buffer.from(JSON.stringify({ ts: 1 }), 'utf8')])

      for (const script of [badJson, noCid]) {
        try {
          parseUpdateRecord(script)
          assert.fail('Unexpected code path')
        } catch (err) {
          assert.equal(err.code, 'ERR_UPDATE_RECORD_MALFORMED')
        }
      }
    })

    it('should reject an invalid endorses txid', () => {
      assert.throws(() => buildUpdateOpReturn({ cid: UPDATE_CID, endorses: 'abc' }), /endorses/)
      assert.throws(() => buildUpdateOpReturn({}), /cid is required/)
    })
  })
})
