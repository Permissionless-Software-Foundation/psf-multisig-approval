/*
  PS010 sections 4.1 - 4.4 (and the PSF lokad framing it builds on) -
  registry-record and epoch-boundary vectors.

  These vectors freeze the `PSP1` registry record that PS009 v2 approves:

    - the field-by-field byte layout of the spec's genesis fixture,
    - the uint64 little-endian encodings of `validFromHeight` / `satsPerMb`,
    - the pool payout address field (mainnet P2SH32, testnet) and the forms the
      spec forbids (token-aware, no prefix, uppercase),
    - encode -> parse -> encode round-trips,
    - the append-only chain rule (PS010 section 4.3): genesis prev-txid of 32
      zeros, each epoch linking to its predecessor, no forks, no re-announcing
      at the same or a lower height,
    - the epoch interval (PS010 section 4.4): [H_i, H_{i+1}) with the latest
      epoch extending to +infinity, resolved by block height only.

  Every expected value is either lifted from the frozen spec or is a fixed
  output of this reference implementation asserted byte-for-byte.
*/

// npm libraries
import { assert } from 'chai'
import bitcore from '@chris.troutner/bitcore-lib-cash'

// Local libraries
import {
  PSP1_DETECTION_PREFIX,
  PSP1_LOKAD_HEX,
  ZERO_TXID,
  buildUpdateTransaction,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record,
  resolveRegistryEpoch,
  validateRegistryChain
} from '../../lib/ps009v2/index.js'
import { opReturnScript } from '../../lib/ps009v2/script.js'
import * as mockData from './mocks/ps009v2-boundary-mocks.js'

// PS010 section 4.1 genesis announcement fixture (frozen spec bytes).
const PSP1_GENESIS_HEX = '6a0450535031010136626974636f696e636173683a707a7970646633777638397a7937356d766a6a346165746e36336e71387363336375666d6e6b7a7a6a7108c0090e000000000008d007000000000000200000000000000000000000000000000000000000000000000000000000000000'

// The spec fixture's pool address is 54 UTF-8 bytes, so the field offsets in
// the scriptPubKey are fixed.
const POOL_ADDR_BYTES = 54
const OFFSET_LOKAD = 0 // 6a 04 50535031  (12 hex chars)
const OFFSET_VERSION = 12 // 01 01
const OFFSET_POOL_ADDR_LEN = 16 // 36
const OFFSET_POOL_ADDR = 18
const OFFSET_HEIGHT = OFFSET_POOL_ADDR + POOL_ADDR_BYTES * 2 // 08 <8 bytes>
const OFFSET_SATS_PER_MB = OFFSET_HEIGHT + 18
const OFFSET_PREV_TXID = OFFSET_SATS_PER_MB + 18 // 20 <32 bytes>

// Build a signed PSP1 announcement from a council UTXO.
function announce ({ prevRegistryTxid, poolCashAddr, validFromHeight, satsPerMb, fundingTxid }) {
  const council = mockData.council(2, 3)

  return buildUpdateTransaction({
    poolCashAddr,
    satsPerMb,
    validFromHeight,
    prevRegistryTxid,
    inputs: [mockData.councilUtxo(council, { txid: fundingTxid })],
    council,
    privKeys: mockData.signingKeys([0, 1])
  })
}

// Three chained registry epochs (PS010 section 4.3).
const COUNCIL = mockData.council(2, 3)
const EPOCH_1 = announce({
  prevRegistryTxid: ZERO_TXID,
  poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
  validFromHeight: 920000,
  satsPerMb: 2000,
  fundingTxid: 'a'.repeat(64)
})
const EPOCH_2 = announce({
  prevRegistryTxid: EPOCH_1.txid,
  poolCashAddr: 'bitcoincash:prkvp7vrmyyf5t93f8rdm39e8zk05h5w0sa27uxqlr',
  validFromHeight: 920500,
  satsPerMb: 2500,
  fundingTxid: 'b'.repeat(64)
})
const EPOCH_3 = announce({
  prevRegistryTxid: EPOCH_2.txid,
  poolCashAddr: 'bitcoincash:pq7tah9gxqqz9jjcjhe8kyzsmf9cfpvunc0vhx46g8',
  validFromHeight: 921000,
  satsPerMb: 3000,
  fundingTxid: 'c'.repeat(64)
})
const EPOCHS = [EPOCH_1, EPOCH_2, EPOCH_3]
const CHAIN_ENTRIES = EPOCHS.map(built => ({
  txid: built.txid,
  record: parsePsP1Record(built)
}))

describe('#ps009v2 registry epoch vectors', () => {
  describe('#PSP1 byte layout (PS010 section 4.1)', () => {
    it('should reproduce the frozen genesis fixture byte-for-byte', () => {
      const record = encodePsP1({
        poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
        validFromHeight: 920000,
        satsPerMb: 2000,
        prevRegistryTxid: ZERO_TXID
      })

      assert.equal(record.scriptHex, PSP1_GENESIS_HEX)
      assert.equal(record.scriptHex.length, 2 * (5 + 2 + 1 + 1 + POOL_ADDR_BYTES + 1 + 8 + 1 + 8 + 1 + 32))
    })

    it('should lay out every field at the spec offset', () => {
      const hex = PSP1_GENESIS_HEX

      // OP_RETURN (6a) + direct 4-byte push (04) of the 'PSP1' lokad.
      assert.equal(hex.slice(OFFSET_LOKAD, OFFSET_VERSION), '6a0450535031')
      assert.equal(hex.slice(OFFSET_LOKAD, OFFSET_VERSION), PSP1_DETECTION_PREFIX)
      assert.equal(hex.slice(2, 4), '04')

      // version: 1-byte push, value 0x01.
      assert.equal(hex.slice(OFFSET_VERSION, OFFSET_POOL_ADDR_LEN), '0101')

      // poolCashAddr: UTF-8 cashaddr *with* the network prefix.
      assert.equal(hex.slice(OFFSET_POOL_ADDR_LEN, OFFSET_POOL_ADDR), '36')
      assert.equal(
        Buffer.from(hex.slice(OFFSET_POOL_ADDR, OFFSET_HEIGHT), 'hex').toString('utf8'),
        'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      )

      // validFromHeight: uint64 little-endian, always 8 bytes.
      assert.equal(hex.slice(OFFSET_HEIGHT, OFFSET_HEIGHT + 2), '08')
      assert.equal(hex.slice(OFFSET_HEIGHT + 2, OFFSET_SATS_PER_MB), 'c0090e0000000000')
      assert.equal(Buffer.from('c0090e0000000000', 'hex').readUInt32LE(0), 920000)

      // satsPerMb: uint64 little-endian, always 8 bytes.
      assert.equal(hex.slice(OFFSET_SATS_PER_MB, OFFSET_SATS_PER_MB + 2), '08')
      assert.equal(hex.slice(OFFSET_SATS_PER_MB + 2, OFFSET_PREV_TXID), 'd007000000000000')
      assert.equal(Buffer.from('d007000000000000', 'hex').readUInt32LE(0), 2000)

      // prevRegistryTxid: 32 raw bytes, internal byte order; genesis = zeros.
      assert.equal(hex.slice(OFFSET_PREV_TXID, OFFSET_PREV_TXID + 2), '20')
      assert.equal(hex.slice(OFFSET_PREV_TXID + 2), '00'.repeat(32))
      assert.equal(hex.slice(OFFSET_PREV_TXID + 2).length, 64)
    })

    it('should round-trip the spec fixture through the codec unchanged', () => {
      const record = parsePsP1Record(PSP1_GENESIS_HEX)

      assert.equal(record.lokad, 'PSP1')
      assert.equal(record.version, 1)
      assert.equal(record.poolCashAddr, 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq')
      assert.equal(record.validFromHeight, 920000)
      assert.equal(record.satsPerMb, 2000)
      assert.equal(record.prevRegistryTxid, ZERO_TXID)

      const reEncoded = encodePsP1({
        poolCashAddr: record.poolCashAddr,
        validFromHeight: record.validFromHeight,
        satsPerMb: record.satsPerMb,
        prevRegistryTxid: record.prevRegistryTxid
      })
      assert.equal(reEncoded.scriptHex, PSP1_GENESIS_HEX)
    })

    it('should use PSF lokad framing: OP_RETURN + direct 4-byte push', () => {
      // PSP1 detection prefix is OP_RETURN (6a) + push4 (04) + 'PSP1'.
      assert.equal(PSP1_LOKAD_HEX, Buffer.from('PSP1', 'utf8').toString('hex'))
      assert.equal(PSP1_DETECTION_PREFIX, '6a04' + PSP1_LOKAD_HEX)
      assert.equal(opReturnScript([Buffer.from('PSP1', 'utf8')]), '6a0450535031')

      // PS010 section 5.1's Pin Claim lokad uses the same framing: the fixed
      // '0x00510000' lokad is script prefix `6a04 00510000`. This is the
      // pattern the spec says PSP1 detection mirrors, so assert the framing
      // agrees rather than inventing one.
      assert.equal(opReturnScript([Buffer.from('00510000', 'hex')]), '6a0400510000')
      assert.equal('6a0400510000'.slice(0, 4), PSP1_DETECTION_PREFIX.slice(0, 4))

      // PSP1 detection never matches a Pin Claim and vice versa.
      assert.isFalse(isPsP1Record('6a0400510000'))
      assert.isFalse(isPsP1Record('6a04505350')) // truncated lokad
      assert.isTrue(isPsP1Record(PSP1_GENESIS_HEX))
    })
  })

  describe('#uint64 little-endian field vectors (satsPerMb, validFromHeight)', () => {
    const SATS_VECTORS = [
      { value: 0, le: '0000000000000000' },
      { value: 1, le: '0100000000000000' },
      { value: 2000, le: 'd007000000000000' },
      { value: 4294967296, le: '0000000001000000' },
      { value: '9007199254740992', le: '0000000000002000' },
      { value: BigInt('18446744073709551615'), le: 'ffffffffffffffff' }
    ]

    for (const vector of SATS_VECTORS) {
      it(`should encode satsPerMb ${vector.value} as ${vector.le}`, () => {
        const record = encodePsP1({
          poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
          validFromHeight: 1,
          satsPerMb: vector.value,
          prevRegistryTxid: ZERO_TXID
        })

        // satsPerMb sits at a fixed offset because the fixture pool address is
        // always 54 UTF-8 bytes and both uint64 fields are always 8 bytes.
        assert.equal(
          record.scriptHex.slice(OFFSET_SATS_PER_MB + 2, OFFSET_PREV_TXID),
          vector.le
        )

        const parsed = parsePsP1Record(record.scriptHex)
        if (vector.value === '9007199254740992') {
          // 2^53 does not fit a safe JS integer; the codec accepts the decimal
          // string and decodes back to a BigInt (no precision loss).
          assert.isTrue(typeof parsed.satsPerMb === 'bigint')
          assert.equal(parsed.satsPerMb, BigInt(vector.value))
        } else if (typeof vector.value === 'bigint' && vector.value > BigInt(Number.MAX_SAFE_INTEGER)) {
          // Above 2^53 the codec returns a BigInt so no precision is lost.
          assert.isTrue(typeof parsed.satsPerMb === 'bigint')
          assert.equal(parsed.satsPerMb, vector.value)
        } else {
          assert.equal(parsed.satsPerMb, Number(vector.value))
        }
      })
    }

    it('should encode validFromHeight little-endian with 8 bytes', () => {
      const heights = [0, 1, 255, 256, 65536, 920000, 4294967295]
      for (const height of heights) {
        const record = encodePsP1({
          poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
          validFromHeight: height,
          satsPerMb: 2000,
          prevRegistryTxid: ZERO_TXID
        })

        const field = record.scriptHex.slice(OFFSET_HEIGHT + 2, OFFSET_SATS_PER_MB)
        assert.equal(field.length, 16)
        assert.equal(parsePsP1Record(record.scriptHex).validFromHeight, height)

        // The first four bytes little-endian match the value; the top four are
        // zero for every real block height (the spec still requires 8 bytes).
        const expected = Buffer.alloc(8)
        expected.writeUInt32LE(height, 0)
        assert.equal(field, expected.toString('hex'))
      }
    })

    it('should reject out-of-range and non-integer field values', () => {
      const base = {
        poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
        validFromHeight: 920000,
        satsPerMb: 2000,
        prevRegistryTxid: ZERO_TXID
      }

      assert.throws(() => encodePsP1({ ...base, satsPerMb: -1 }), /satsPerMb/)
      assert.throws(() => encodePsP1({ ...base, satsPerMb: 1.5 }), /satsPerMb/)
      assert.throws(() => encodePsP1({ ...base, satsPerMb: 'lots' }), /satsPerMb/)
      assert.throws(() => encodePsP1({ ...base, satsPerMb: BigInt('18446744073709551616') }), /uint64/)
      assert.throws(() => encodePsP1({ ...base, validFromHeight: undefined }), /validFromHeight is required/)
      assert.throws(() => encodePsP1({ ...base, prevRegistryTxid: 'ab' }), /prevRegistryTxid/)
    })
  })

  describe('#pool payout address field (PS010 section 4.1)', () => {
    const POOL_ADDR_VECTORS = [
      {
        name: 'mainnet P2SH20 pool address',
        address: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      },
      {
        name: 'mainnet P2SH32 pool address (60-char payload)',
        // The spec's pool deposit address is P2SH32; bitcore-lib-cash 8.25.x
        // can not decode P2SH32, so the codec validates prefix + charset only.
        address: 'bitcoincash:p' + 'q'.repeat(59)
      },
      {
        name: 'testnet/chipnet pool address',
        address: 'bchtest:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      }
    ]

    for (const vector of POOL_ADDR_VECTORS) {
      it(`should round-trip a ${vector.name} byte-for-byte`, () => {
        const record = encodePsP1({
          poolCashAddr: vector.address,
          validFromHeight: 920000,
          satsPerMb: 2000,
          prevRegistryTxid: ZERO_TXID
        })

        // UTF-8 encoding of the address, with the network prefix, no token
        // prefix, and a length-prefixed push.
        const addrBytes = Buffer.from(vector.address, 'utf8')
        assert.isTrue(record.scriptHex.includes('0' + addrBytes.length.toString(16) + addrBytes.toString('hex')) ||
          record.scriptHex.includes(addrBytes.length.toString(16) + addrBytes.toString('hex')))

        const parsed = parsePsP1Record(record.scriptHex)
        assert.equal(parsed.poolCashAddr, vector.address)

        const reEncoded = encodePsP1({
          poolCashAddr: parsed.poolCashAddr,
          validFromHeight: parsed.validFromHeight,
          satsPerMb: parsed.satsPerMb,
          prevRegistryTxid: parsed.prevRegistryTxid
        })
        assert.equal(reEncoded.scriptHex, record.scriptHex)
      })
    }

    it('should reject token-aware, prefix-less, and non-lowercase pool addresses', () => {
      const base = {
        validFromHeight: 920000,
        satsPerMb: 2000,
        prevRegistryTxid: ZERO_TXID
      }

      // PS010: "No token-aware address".
      assert.throws(() => encodePsP1({
        ...base,
        poolCashAddr: 'simpleledger:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      }), /must start with/)

      // The network prefix is required on chain.
      assert.throws(() => encodePsP1({
        ...base,
        poolCashAddr: 'pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      }), /must start with/)

      assert.throws(() => encodePsP1({
        ...base,
        poolCashAddr: 'BITCOINCASH:PZYPDF3WV89ZY75MVJJ4AETN63NQ8SC3CUFMNKZZJQ'
      }), /must start with/)

      // Mixed case / non-cashaddr characters are rejected too.
      assert.throws(() => encodePsP1({
        ...base,
        poolCashAddr: 'bitcoincash:Pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq'
      }), /lowercase cashaddr/)
      assert.throws(() => encodePsP1({ ...base, poolCashAddr: 'bitcoincash:pzyp df3' }), /lowercase cashaddr/)
      assert.throws(() => encodePsP1({ ...base, poolCashAddr: 42 }), /poolCashAddr is required/)
    })
  })

  describe('#epoch chain append-only rule (PS010 section 4.3)', () => {
    it('should build three chained epochs that each link to the previous txid', () => {
      const records = EPOCHS.map(built => parsePsP1Record(built))

      assert.equal(records.length, 3)
      assert.equal(records[0].prevRegistryTxid, ZERO_TXID)
      assert.equal(records[1].prevRegistryTxid, EPOCHS[0].txid)
      assert.equal(records[2].prevRegistryTxid, EPOCHS[1].txid)

      // Every announcement is a real council-signed transaction whose vout[0]
      // is the PSP1 record, so the chain links real txids.
      EPOCHS.forEach((built, index) => {
        assert.equal(built.mode, 'announcement')
        assert.isTrue(built.signed)
        assert.equal(built.tx.outputs[0].script.toHex(), built.opReturnHex)
        assert.equal(records[index].poolCashAddr, built.record.poolCashAddr)
        assert.equal(records[index].satsPerMb, built.record.satsPerMb)
        assert.equal(records[index].validFromHeight, built.record.validFromHeight)
      })

      // The epochs carry distinct operative values (a re-announce changes the
      // rate and/or the pool address, per PS010 section 4).
      assert.notEqual(records[0].poolCashAddr, records[1].poolCashAddr)
      assert.notEqual(records[1].satsPerMb, records[2].satsPerMb)
    })

    it('should accept the append-only chain and expose the epochs in order', () => {
      const result = validateRegistryChain(CHAIN_ENTRIES)

      assert.isTrue(result.valid)
      assert.deepEqual(result.errors, [])
      assert.equal(result.length, 3)
      assert.deepEqual(
        result.epochs.map(epoch => epoch.txid),
        EPOCHS.map(built => built.txid)
      )
      assert.deepEqual(result.epochs.map(epoch => epoch.satsPerMb), [2000, 2500, 3000])
      assert.deepEqual(result.epochs.map(epoch => epoch.validFromHeight), [920000, 920500, 921000])
    })

    it('should reject a genesis record with a non-zero prevRegistryTxid', () => {
      const result = validateRegistryChain([{ txid: EPOCH_2.txid, record: parsePsP1Record(EPOCH_2) }])

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'ERR_REGISTRY_GENESIS_PREV_NONZERO')
      assert.equal(result.errors[0].index, 0)
    })

    it('should reject a gap in the chain (skipped epoch)', () => {
      const result = validateRegistryChain([
        { txid: EPOCH_1.txid, record: parsePsP1Record(EPOCH_1) },
        { txid: EPOCH_3.txid, record: parsePsP1Record(EPOCH_3) }
      ])

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'ERR_REGISTRY_CHAIN_MISMATCH')
      assert.equal(result.errors[0].index, 1)
      assert.include(result.errors[0].message, EPOCH_1.txid)
    })

    it('should reject a fork (two children of the same parent)', () => {
      // Both EPOCH_2 and this rival announcement claim EPOCH_1 as their parent.
      const rival = announce({
        prevRegistryTxid: EPOCH_1.txid,
        poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
        validFromHeight: 920700,
        satsPerMb: 9999,
        fundingTxid: 'd'.repeat(64)
      })
      assert.notEqual(rival.txid, EPOCH_2.txid)

      const result = validateRegistryChain([
        { txid: EPOCH_1.txid, record: parsePsP1Record(EPOCH_1) },
        { txid: EPOCH_2.txid, record: parsePsP1Record(EPOCH_2) },
        { txid: rival.txid, record: parsePsP1Record(rival) }
      ])

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'ERR_REGISTRY_CHAIN_MISMATCH')
      assert.equal(result.errors[0].index, 2)
    })

    it('should reject a duplicate announcement', () => {
      const result = validateRegistryChain([
        { txid: EPOCH_1.txid, record: parsePsP1Record(EPOCH_1) },
        { txid: EPOCH_1.txid, record: parsePsP1Record(EPOCH_1) }
      ])

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'ERR_REGISTRY_DUPLICATE_TXID')
    })

    it('should reject an epoch that does not raise validFromHeight', () => {
      const sameHeight = announce({
        prevRegistryTxid: EPOCH_1.txid,
        poolCashAddr: 'bitcoincash:prkvp7vrmyyf5t93f8rdm39e8zk05h5w0sa27uxqlr',
        validFromHeight: 920000,
        satsPerMb: 2500,
        fundingTxid: 'f'.repeat(64)
      })

      const result = validateRegistryChain([
        { txid: EPOCH_1.txid, record: parsePsP1Record(EPOCH_1) },
        { txid: sameHeight.txid, record: parsePsP1Record(sameHeight) }
      ])

      assert.isFalse(result.valid)
      assert.equal(result.errors[0].code, 'ERR_REGISTRY_HEIGHT_NOT_INCREASING')
      assert.equal(result.errors[0].index, 1)
    })

    it('should reject non-PSP1 entries, missing txids, and malformed records', () => {
      const notPsP1 = validateRegistryChain([
        { txid: 'a'.repeat(64), scriptHex: '6a0400510000' }
      ])
      assert.isFalse(notPsP1.valid)
      assert.equal(notPsP1.errors[0].code, 'ERR_REGISTRY_NOT_PSP1')

      const missingTxid = validateRegistryChain([
        { record: parsePsP1Record(EPOCH_1) }
      ])
      assert.isFalse(missingTxid.valid)
      assert.equal(missingTxid.errors[0].code, 'ERR_REGISTRY_TXID_MISSING')

      const unknownVersion = validateRegistryChain([
        {
          txid: 'a'.repeat(64),
          scriptHex: PSP1_GENESIS_HEX.replace('505350310101', '505350310102')
        }
      ])
      assert.isFalse(unknownVersion.valid)
      assert.equal(unknownVersion.errors[0].code, 'ERR_PSP1_UNKNOWN_VERSION')

      const truncated = validateRegistryChain([
        { txid: 'a'.repeat(64), scriptHex: PSP1_GENESIS_HEX.slice(0, 200) }
      ])
      assert.isFalse(truncated.valid)
      assert.equal(truncated.errors[0].code, 'ERR_PSP1_MALFORMED')
    })

    it('should accept entries as decoded records or as script hex', () => {
      const byRecord = validateRegistryChain(CHAIN_ENTRIES)
      const byScript = validateRegistryChain(EPOCHS.map(built => ({
        txid: built.txid,
        scriptHex: built.opReturnHex
      })))
      const byTx = validateRegistryChain(EPOCHS.map(built => ({
        txid: built.txid,
        record: built
      })))

      assert.isTrue(byScript.valid)
      assert.isTrue(byTx.valid)
      assert.deepEqual(byScript.epochs, byRecord.epochs)
      assert.deepEqual(byTx.epochs, byRecord.epochs)
    })
  })

  describe('#epoch interval boundaries (PS010 section 4.4)', () => {
    it('should resolve [H_i, H_{i+1}) at every boundary', () => {
      const epochs = CHAIN_ENTRIES

      // Below the first epoch there is no registry epoch at all.
      assert.isNull(resolveRegistryEpoch({ epochs, height: 0 }))
      assert.isNull(resolveRegistryEpoch({ epochs, height: 919999 }))

      const atStart = resolveRegistryEpoch({ epochs, height: 920000 })
      assert.equal(atStart.index, 0)
      assert.equal(atStart.epoch.satsPerMb, 2000)
      assert.equal(atStart.validFromHeight, 920000)
      assert.equal(atStart.nextHeight, 920500)

      // Inclusive start, exclusive end.
      assert.equal(resolveRegistryEpoch({ epochs, height: 920499 }).index, 0)
      assert.equal(resolveRegistryEpoch({ epochs, height: 920500 }).index, 1)
      assert.equal(resolveRegistryEpoch({ epochs, height: 920999 }).index, 1)
      assert.equal(resolveRegistryEpoch({ epochs, height: 921000 }).index, 2)

      // The latest epoch extends to +infinity; resolution is height-only.
      const latest = resolveRegistryEpoch({ epochs, height: 5000000 })
      assert.equal(latest.index, 2)
      assert.isNull(latest.nextHeight)
      assert.equal(latest.epoch.satsPerMb, 3000)
      assert.equal(latest.epoch.poolCashAddr, 'bitcoincash:pq7tah9gxqqz9jjcjhe8kyzsmf9cfpvunc0vhx46g8')
    })

    it('should resolve the same epoch for shuffled input order', () => {
      const shuffled = [CHAIN_ENTRIES[2], CHAIN_ENTRIES[0], CHAIN_ENTRIES[1]]

      for (const height of [920000, 920499, 920500, 921000, 9999999]) {
        assert.equal(
          resolveRegistryEpoch({ epochs: shuffled, height }).epoch.validFromHeight,
          resolveRegistryEpoch({ epochs: CHAIN_ENTRIES, height }).epoch.validFromHeight
        )
      }
    })

    it('should accept a validated chain result directly', () => {
      const chain = validateRegistryChain(CHAIN_ENTRIES)
      const resolved = resolveRegistryEpoch({ chain, height: 920600 })

      assert.equal(resolved.index, 1)
      assert.equal(resolved.epoch.poolCashAddr, 'bitcoincash:prkvp7vrmyyf5t93f8rdm39e8zk05h5w0sa27uxqlr')
    })

    it('should guard against empty epochs and bad heights', () => {
      assert.throws(() => resolveRegistryEpoch({ epochs: [], height: 1 }), /non-empty array/)
      assert.throws(() => resolveRegistryEpoch({ height: 1 }), /non-empty array/)
      assert.throws(() => resolveRegistryEpoch({ epochs: CHAIN_ENTRIES, height: -1 }), /non-negative integer/)
      assert.throws(() => resolveRegistryEpoch({ epochs: CHAIN_ENTRIES, height: 1.5 }), /non-negative integer/)
    })
  })

  describe('#announcement transaction round-trips', () => {
    it('should encode -> parse -> encode every epoch without drift', () => {
      for (const built of EPOCHS) {
        const record = parsePsP1Record(built)
        const reEncoded = encodePsP1({
          poolCashAddr: record.poolCashAddr,
          validFromHeight: record.validFromHeight,
          satsPerMb: record.satsPerMb,
          prevRegistryTxid: record.prevRegistryTxid
        })

        assert.equal(reEncoded.scriptHex, built.opReturnHex)
        assert.equal(record.scriptHex, built.opReturnHex)
        assert.equal(isPsP1Record(reEncoded.scriptHex), true)
      }
    })

    it('should parse from the built transaction, raw hex, ASM, and tx-details shapes', () => {
      const built = EPOCH_2

      const fromBuilt = parsePsP1Record(built)
      const fromHex = parsePsP1Record(built.hex)
      const fromAsm = parsePsP1Record(new bitcore.Script(built.opReturnHex).toASM())
      const fromDetails = parsePsP1Record({
        txid: built.txid,
        vin: [{ address: COUNCIL.address }],
        vout: [{ scriptPubKey: { hex: built.opReturnHex } }]
      })
      const fromOutputs = parsePsP1Record(built.tx.toObject())

      for (const record of [fromBuilt, fromHex, fromAsm, fromDetails, fromOutputs]) {
        assert.equal(record.poolCashAddr, built.record.poolCashAddr)
        assert.equal(record.satsPerMb, 2500)
        assert.equal(record.validFromHeight, 920500)
        assert.equal(record.prevRegistryTxid, EPOCH_1.txid)
      }
    })

    it('should keep the announcement OP_RETURN in vout[0] and change at the council', () => {
      const built = EPOCH_3

      assert.equal(built.tx.outputs[0].satoshis, 0)
      assert.equal(built.tx.outputs[0].script.toHex(), built.opReturnHex)
      assert.equal(
        new bitcore.Address(built.tx.outputs[1].script).toString(),
        COUNCIL.address
      )
      assert.equal(built.record.prevRegistryTxid, EPOCH_2.txid)
    })
  })
})
