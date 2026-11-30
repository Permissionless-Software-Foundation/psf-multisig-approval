/*
  PS009 v2 section 2 - council-boundary vectors for n-of-m P2SH derivation.

  Each vector freezes a council shape that the registry actually needs:
  2-of-3 (small council), 3-of-5 (the PS009 v2 example), 5-of-7 (a large
  council), 3-of-3 (threshold == total) and 1-of-2 (threshold 1). The expected
  address and scripts are literal strings so an accidental change to key
  sorting, compression, the redeem-script layout or the P2SH hashing fails
  loudly rather than silently producing a different council address.

  The same vectors also assert the *construction* (sorted compressed keys ->
  redeem script -> HASH160 -> P2SH scriptPubKey -> cashaddr), so the expected
  literals are cross-checked against the spec procedure, not just against this
  implementation's previous output.
*/

// npm libraries
import { assert } from 'chai'
import bitcore from '@chris.troutner/bitcore-lib-cash'

// Local libraries
import { deriveCouncilAddress } from '../../lib/ps009v2/index.js'
import {
  CASHADDR_PREFIX,
  TESTNET_CASHADDR_PREFIX
} from '../../lib/ps009v2/council.js'
import * as mockData from './mocks/ps009v2-boundary-mocks.js'

// OP_1 .. OP_16 are 0x51 .. 0x60.
function smallIntOpcode (value) {
  return (0x50 + value).toString(16)
}

function hash160 (hex) {
  return bitcore.crypto.Hash.sha256ripemd160(Buffer.from(hex, 'hex')).toString('hex')
}

// Council shapes used by the registry, with frozen expected bytes.
const COUNCIL_VECTORS = [
  {
    name: '2-of-3',
    requiredSignatures: 2,
    totalKeys: 3,
    address: 'bitcoincash:prkvp7vrmyyf5t93f8rdm39e8zk05h5w0sa27uxqlr',
    scriptHex: 'a914ecc0f983d9089a2cb149c6ddc4b938acfa5e8e7c87',
    redeemScript: '5221023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1' +
      '2102466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27' +
      '21034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa' +
      '53ae'
  },
  {
    name: '3-of-5',
    requiredSignatures: 3,
    totalKeys: 5,
    address: 'bitcoincash:prh79ayd2udl7j4r3d0n4axkp2kgtauylvfll8fesw',
    scriptHex: 'a914efe2f48d571bff4aa38b5f3af4d60aac85f784fb87',
    redeemScript: '5321023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1' +
      '2102466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27' +
      '21029ac20335eb38768d2052be1dbbc3c8f6178407458e51e6b4ad22f1d91758895b' +
      '21032c0b7cf95324a07d05398b240174dc0c2be444d96b159aa6c7f7b1e668680991' +
      '21034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa' +
      '55ae'
  },
  {
    name: '5-of-7',
    requiredSignatures: 5,
    totalKeys: 7,
    address: 'bitcoincash:prwh45nxmf6c348f5s5h0g2m8l92v5v5eqq3ve78nw',
    scriptHex: 'a914dd7ad266da7588d4e9a42977a15b3fcaa65194c887',
    redeemScript: '5521023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1' +
      '2102466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27' +
      '21029ac20335eb38768d2052be1dbbc3c8f6178407458e51e6b4ad22f1d91758895b' +
      '21032c0b7cf95324a07d05398b240174dc0c2be444d96b159aa6c7f7b1e668680991' +
      '21034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa' +
      '21035ab4689e400a4a160cf01cd44730845a54768df8547dcdf073d964f109f18c30' +
      '21037962d45b38e8bcf82fa8efa8432a01f20c9a53e24c7d3f11df197cb8e70926da' +
      '57ae'
  },
  {
    name: '3-of-3',
    requiredSignatures: 3,
    totalKeys: 3,
    address: 'bitcoincash:pq7tah9gxqqz9jjcjhe8kyzsmf9cfpvunc0vhx46g8',
    scriptHex: 'a9143cbedca8300022ca5895f27b1050da4b84859c9e87',
    redeemScript: '5321023c72addb4fdf09af94f0c94d7fe92a386a7e70cf8a1d85916386bb2535c7b1b1' +
      '2102466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27' +
      '21034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa' +
      '53ae'
  },
  {
    name: '1-of-2',
    requiredSignatures: 1,
    totalKeys: 2,
    address: 'bitcoincash:pr38gg5sc3l8dq4uqm2d7zvj98qn3a5wsgr4wfgq89',
    scriptHex: 'a914e2742290c47e7682bc06d4df099229c138f68e8287',
    redeemScript: '512102466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27' +
      '21034f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa' +
      '52ae'
  }
]

describe('#ps009v2 council boundary vectors', () => {
  describe('#n-of-m derivation (section 2)', () => {
    for (const vector of COUNCIL_VECTORS) {
      it(`should derive the frozen ${vector.name} council address and scripts`, () => {
        const result = deriveCouncilAddress({
          pubkeys: mockData.pubkeys.slice(0, vector.totalKeys),
          requiredSignatures: vector.requiredSignatures
        })

        assert.equal(result.address, vector.address)
        assert.equal(result.scriptHex, vector.scriptHex)
        assert.equal(result.redeemScript, vector.redeemScript)
        assert.equal(result.requiredSignatures, vector.requiredSignatures)
        assert.equal(result.threshold, vector.requiredSignatures)
        assert.equal(result.m, vector.requiredSignatures)
        assert.equal(result.n, vector.totalKeys)
        assert.equal(result.publicKeys.length, vector.totalKeys)
      })

      it(`should build ${vector.name} from sorted compressed keys per the spec procedure`, () => {
        const pubkeys = mockData.pubkeys.slice(0, vector.totalKeys)
        const result = deriveCouncilAddress({
          pubkeys,
          requiredSignatures: vector.requiredSignatures
        })

        // 1. Keys are sorted lexicographically, then pushed as 33-byte data.
        const sorted = pubkeys.slice().sort()
        assert.deepEqual(result.publicKeys, sorted)

        const expectedRedeem = smallIntOpcode(vector.requiredSignatures) +
          sorted.map(pubkey => '21' + pubkey).join('') +
          smallIntOpcode(sorted.length) +
          'ae'
        assert.equal(result.redeemScript, expectedRedeem)

        // 2. P2SH scriptPubKey is HASH160(redeemScript), wrapped a914..87.
        const expectedScript = 'a914' + hash160(expectedRedeem) + '87'
        assert.equal(result.scriptHex, expectedScript)

        // 3. bitcore agrees that the script is the address's output.
        const address = new bitcore.Address(new bitcore.Script(result.scriptHex))
        assert.equal(address.toString(), result.address)
        assert.equal(address.type, 'scripthash')
        assert.equal(address.hashBuffer.toString('hex'), hash160(expectedRedeem))
      })

      it(`should be deterministic for ${vector.name} across repeat and permuted calls`, () => {
        const pubkeys = mockData.pubkeys.slice(0, vector.totalKeys)
        const first = deriveCouncilAddress({
          pubkeys,
          requiredSignatures: vector.requiredSignatures
        })
        const repeated = deriveCouncilAddress({
          pubkeys,
          requiredSignatures: vector.requiredSignatures
        })
        const shuffled = deriveCouncilAddress({
          pubkeys: pubkeys.slice().reverse(),
          requiredSignatures: vector.requiredSignatures
        })

        assert.deepEqual(first, repeated)
        assert.equal(shuffled.address, first.address)
        assert.equal(shuffled.scriptHex, first.scriptHex)
        assert.equal(shuffled.redeemScript, first.redeemScript)
      })
    }

    it('should accept uppercase public keys and canonicalize them to lowercase', () => {
      const pubkeys = mockData.pubkeys.slice(0, 3)
      const lower = deriveCouncilAddress({ pubkeys, requiredSignatures: 2 })
      const upper = deriveCouncilAddress({
        pubkeys: pubkeys.map(pubkey => pubkey.toUpperCase()),
        requiredSignatures: 2
      })

      assert.equal(upper.address, lower.address)
      assert.deepEqual(upper.publicKeys, lower.publicKeys)
      for (const pubkey of upper.publicKeys) {
        assert.equal(pubkey, pubkey.toLowerCase())
      }
    })

    it('should derive 1-of-1 (a single-operator council) and the 50%+1 default', () => {
      const single = deriveCouncilAddress({ pubkeys: mockData.pubkeys.slice(0, 1) })
      assert.equal(single.requiredSignatures, 1)
      assert.equal(single.n, 1)
      assert.match(single.redeemScript, /^5121[0-9a-f]{66}51ae$/)

      // PS009 v1's default: floor(m / 2) + 1.
      for (const total of [2, 3, 4, 5, 6, 7]) {
        const result = deriveCouncilAddress({ pubkeys: mockData.pubkeys.slice(0, total) })
        assert.equal(result.requiredSignatures, Math.floor(total / 2) + 1)
        assert.equal(result.n, total)
      }
    })
  })

  describe('#network and cashaddr prefix', () => {
    it('should use the mainnet bitcoincash: prefix by default', () => {
      const result = deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2
      })

      assert.equal(result.network, 'mainnet')
      assert.equal(result.cashaddrPrefix, 'bitcoincash:')
      assert.equal(result.cashaddrPrefix, CASHADDR_PREFIX)
      assert.isTrue(result.address.startsWith('bitcoincash:'))
      assert.isTrue(result.address.startsWith(result.cashaddrPrefix))
      // P2SH cashaddr version byte is 'p'.
      assert.equal(result.address.charAt(CASHADDR_PREFIX.length), 'p')
    })

    it('should resolve testnet and chipnet to the same bchtest: address and script', () => {
      const mainnet = deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2
      })
      const testnet = deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2,
        network: 'testnet'
      })
      const chipnet = deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2,
        network: 'chipnet'
      })

      assert.equal(testnet.network, 'testnet')
      assert.equal(chipnet.network, 'testnet')
      assert.equal(testnet.cashaddrPrefix, TESTNET_CASHADDR_PREFIX)
      assert.isTrue(testnet.address.startsWith('bchtest:p'))
      assert.equal(testnet.address, chipnet.address)
      assert.equal(testnet.scriptHex, chipnet.scriptHex)

      // The locking script (and therefore the council) is network-independent;
      // only the cashaddr prefix differs.
      assert.equal(testnet.scriptHex, mainnet.scriptHex)
      assert.equal(testnet.redeemScript, mainnet.redeemScript)
      assert.notEqual(testnet.address, mainnet.address)
      // Cashaddr checksums are prefix-dependent, so compare the payload only.
      function cashaddrPayload (address, prefix) {
        return address.slice(prefix.length, address.length - 8)
      }
      assert.equal(
        cashaddrPayload(testnet.address, TESTNET_CASHADDR_PREFIX),
        cashaddrPayload(mainnet.address, CASHADDR_PREFIX)
      )

      // A bitcore network object resolves the same way as its name.
      const byObject = deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2,
        network: bitcore.Networks.testnet
      })
      assert.equal(byObject.address, testnet.address)
    })

    it('should reject an unsupported network', () => {
      assert.throws(() => deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2,
        network: 'regtest'
      }), /Unsupported network/)

      assert.throws(() => deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 2,
        network: { name: 'nope' }
      }), /Unsupported network object/)
    })
  })

  describe('#threshold boundary errors', () => {
    it('should reject a threshold greater than the number of keys', () => {
      assert.throws(() => deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 3),
        requiredSignatures: 4
      }), /can not exceed/)

      assert.throws(() => deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 5),
        requiredSignatures: 6
      }), /can not exceed/)

      assert.throws(() => deriveCouncilAddress({
        pubkeys: mockData.pubkeys.slice(0, 1),
        requiredSignatures: 2
      }), /can not exceed/)
    })

    it('should reject threshold 0, negative, and non-integer thresholds', () => {
      const pubkeys = mockData.pubkeys.slice(0, 3)

      assert.throws(() => deriveCouncilAddress({ pubkeys, requiredSignatures: 0 }), /at least 1/)
      assert.throws(() => deriveCouncilAddress({ pubkeys, requiredSignatures: -1 }), /at least 1/)
      assert.throws(() => deriveCouncilAddress({ pubkeys, requiredSignatures: 2.5 }), /must be an integer/)
      assert.throws(() => deriveCouncilAddress({ pubkeys, requiredSignatures: '2' }), /must be an integer/)
      assert.throws(() => deriveCouncilAddress({ pubkeys, requiredSignatures: NaN }), /must be an integer/)
    })

    it('should reject missing, empty, duplicate, and non-compressed key lists', () => {
      const pubkeys = mockData.pubkeys.slice(0, 3)

      assert.throws(() => deriveCouncilAddress({}), /pubkeys must be a non-empty array/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: [] }), /pubkeys must be a non-empty array/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: 'not-an-array' }), /pubkeys must be a non-empty array/)
      assert.throws(() => deriveCouncilAddress({
        pubkeys: [pubkeys[0], pubkeys[0], pubkeys[1]],
        requiredSignatures: 2
      }), /Duplicate public key/)
      assert.throws(() => deriveCouncilAddress({
        pubkeys: [pubkeys[0], pubkeys[0].toUpperCase()],
        requiredSignatures: 1
      }), /Duplicate public key/)

      // Uncompressed keys are rejected outright (PS009 v2 section 2 requires
      // compressed keys). This is the uncompressed form of the first test key.
      const uncompressed = '044f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa385b6b1b8ead809ca67454d9683fcf2ba03456d6fe2c4abe2b07f0fbdbb2f1c1'
      assert.match(uncompressed, /^04/)
      assert.throws(() => deriveCouncilAddress({
        pubkeys: [...pubkeys.slice(0, 2), uncompressed],
        requiredSignatures: 2
      }), /compressed public key/)

      assert.throws(() => deriveCouncilAddress({ pubkeys: [null], requiredSignatures: 1 }), /must be a hex string/)
      assert.throws(() => deriveCouncilAddress({ pubkeys: ['02' + '11'.repeat(31)], requiredSignatures: 1 }), /compressed public key/)
    })
  })
})
