/*
  PS009 v2 sections 5 and 6 step 9 - Update/Approval boundary vectors.

  The council-boundary vectors here cover the signature arithmetic an n-of-m
  council actually hits in operation:

    - no signature, one signature, threshold reached, one more than threshold,
    - a missing signature (partial AT handed to the next operator),
    - a key that is not on the council (must be rejected, not ignored),
    - double-signing (idempotent),
    - signature order (scriptSig is always in redeem-script key order),
    - multi-round signing: operator A signs, operator B adds a signature,
    - 3-of-3 and 1-of-2, where the threshold is the whole council / a single
      operator.

  Every "complete" vector is also verified with the BCH script interpreter, so
  a vector can not pass by merely counting pushes.
*/

// npm libraries
import { assert } from 'chai'
import bitcore from '@chris.troutner/bitcore-lib-cash'

// Local libraries
import {
  addCouncilSignatures,
  buildApprovalTransaction,
  countMultisigSignatures,
  parseApprovalRecord,
  verifyMultisigSpend
} from '../../lib/ps009v2/index.js'
import { DUST_SATOSHIS } from '../../lib/ps009v2/tx.js'
import { dataPushes } from '../../lib/ps009v2/script.js'
import * as mockData from './mocks/ps009v2-boundary-mocks.js'

// Build an Approval Transaction for a given council shape.
function approvalFor ({ requiredSignatures = 2, totalKeys = 3, keyIndexes = [0, 1], councilType, utxid } = {}) {
  const council = councilType || mockData.council(requiredSignatures, totalKeys)
  const utxos = [mockData.councilUtxo(council)]

  const approval = buildApprovalTransaction({
    utxid: utxid || mockData.UPDATE_TXID,
    utxos,
    council,
    privKeys: mockData.signingKeys(keyIndexes),
    referenceAddress: mockData.REFERENCE_ADDRESS
  })

  return { council, utxos, approval }
}

// Verify the AT's first input against the council P2SH script.
function verifyAt (approval, council) {
  return verifyMultisigSpend({
    txHex: approval.hex,
    inputIndex: 0,
    scriptPubKeyHex: council.scriptHex,
    satoshis: 200000
  })
}

describe('#ps009v2 approval boundary vectors', () => {
  describe('#signature counts (2-of-3)', () => {
    it('should build an unsigned AT with zero signatures', () => {
      const { council, approval } = approvalFor({ keyIndexes: [] })

      assert.isFalse(approval.signed)
      assert.isFalse(approval.complete)
      assert.equal(approval.signatures, 0)
      assert.deepEqual(approval.signedBy, [])
      // The unsigned hex still serializes and still parses as an APPROVAL record.
      assert.isAbove(approval.hex.length, 0)
      assert.equal(parseApprovalRecord(approval).updateTxid, mockData.UPDATE_TXID)
      assert.isFalse(verifyAt(approval, council).valid)
    })

    it('should build a single-approve AT (1 of 2) that is not yet complete', () => {
      const { council, approval } = approvalFor({
        requiredSignatures: 2,
        keyIndexes: [0]
      })

      assert.equal(approval.signatures, 1)
      assert.equal(approval.council.requiredSignatures, 2)
      assert.isFalse(approval.complete)
      assert.isFalse(approval.signed)
      assert.deepEqual(approval.signedBy, [mockData.pubkeys[0]])
      assert.isFalse(verifyAt(approval, council).valid)
      // A partial AT must remain serializable for the next signing round.
      assert.doesNotThrow(() => new bitcore.Transaction(approval.hex))
    })

    it('should mark the AT complete when the threshold is reached', () => {
      const { council, approval } = approvalFor({ keyIndexes: [0, 1] })

      assert.equal(approval.signatures, 2)
      assert.isTrue(approval.signed)
      assert.isTrue(approval.complete)
      assert.isTrue(verifyAt(approval, council).valid)
    })

    it('should stay incomplete with one signature missing', () => {
      const { council, approval } = approvalFor({ keyIndexes: [0] })

      assert.equal(approval.signatures, 1)
      assert.isFalse(approval.complete)
      assert.isFalse(verifyAt(approval, council).valid)

      // The interpreter rejects the spend, so validateApproval() step 9 will
      // report INSUFFICIENT_SIGNATURES rather than trusting the count.
      const result = verifyAt(approval, council)
      assert.isFalse(result.valid)
      assert.isString(result.reason)
    })

    it('should cap signatures at the threshold when more than n keys sign', () => {
      const { council, approval } = approvalFor({ keyIndexes: [0, 1, 2] })
      const exactly = approvalFor({ keyIndexes: [0, 1] }).approval

      // 3 keys on a 2-of-3 council: the extra key must not produce an extra
      // signature push (the redeem script only consumes n).
      assert.equal(approval.signatures, 2)
      assert.isTrue(approval.complete)
      assert.deepEqual(approval.signedBy, [mockData.pubkeys[0], mockData.pubkeys[1]])
      assert.equal(approval.hex, exactly.hex)
      assert.equal(approval.txid, exactly.txid)
      assert.isTrue(verifyAt(approval, council).valid)

      // Exactly n DER signature pushes, not one more. (The final push is the
      // redeem script, which is not a signature.)
      const signaturePushes = dataPushes(approval.tx.inputs[0].script.toHex())
        .filter(push => push.length > 8 && push[push.length - 1] === 0x41)
      assert.equal(signaturePushes.length, 2)
    })

    it('should be idempotent when the same key signs twice (double-sign)', () => {
      const single = approvalFor({ keyIndexes: [0] }).approval
      const doubled = approvalFor({ keyIndexes: [0, 0] }).approval
      const doubledMixed = approvalFor({ keyIndexes: [0, 0, 1] }).approval
      const exactly = approvalFor({ keyIndexes: [0, 1] }).approval

      assert.equal(doubled.signatures, 1)
      assert.isFalse(doubled.complete)
      assert.equal(doubled.hex, single.hex)

      // A duplicate can not be used to reach the threshold on its own.
      assert.equal(doubledMixed.signatures, 2)
      assert.isTrue(doubledMixed.complete)
      assert.equal(doubledMixed.hex, exactly.hex)
    })

    it('should place signatures in redeem-script key order regardless of input order', () => {
      const forward = approvalFor({ keyIndexes: [0, 1] }).approval
      const reverse = approvalFor({ keyIndexes: [1, 0] }).approval
      const spaced = approvalFor({ keyIndexes: [2, 0] }).approval
      const spacedReverse = approvalFor({ keyIndexes: [0, 2] }).approval

      assert.equal(forward.hex, reverse.hex)
      assert.equal(forward.txid, reverse.txid)
      assert.equal(spaced.hex, spacedReverse.hex)

      // Both orderings produce valid spends with identical signature counts.
      for (const approval of [forward, reverse, spaced]) {
        assert.equal(approval.signatures, 2)
        assert.isTrue(verifyAt(approval, forward.council).valid)
      }
    })

    it('should reject a signer that is not on the council', () => {
      const council = mockData.council(2, 3)

      for (const privKey of [mockData.outsiderWif, mockData.outsiderKey]) {
        assert.throws(() => buildApprovalTransaction({
          utxid: mockData.UPDATE_TXID,
          utxos: [mockData.councilUtxo(council)],
          council,
          privKeys: [privKey],
          referenceAddress: mockData.REFERENCE_ADDRESS
        }), /is not a council public key/)
      }

      // A council key mixed with an outsider fails the whole build: silently
      // dropping the outsider would make them believe they had signed.
      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos: [mockData.councilUtxo(council)],
        council,
        privKeys: [mockData.wifs[0], mockData.outsiderWif],
        referenceAddress: mockData.REFERENCE_ADDRESS
      }), new RegExp(mockData.outsiderPubkey))

      // A key from a different council shape is equally rejected (2-of-5
      // council, key that only exists in the 3-key council fixture).
      const wider = mockData.council(2, 5)
      assert.throws(() => buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos: [mockData.councilUtxo(wider)],
        council: wider,
        privKeys: [mockData.wifs[6]],
        referenceAddress: mockData.REFERENCE_ADDRESS
      }), /is not a council public key/)
    })
  })

  describe('#threshold == total and threshold == 1', () => {
    it('should require every key for a 3-of-3 council', () => {
      const two = approvalFor({ requiredSignatures: 3, totalKeys: 3, keyIndexes: [0, 1] })
      const three = approvalFor({ requiredSignatures: 3, totalKeys: 3, keyIndexes: [0, 1, 2] })

      assert.equal(two.approval.signatures, 2)
      assert.isFalse(two.approval.complete)
      assert.isFalse(verifyAt(two.approval, two.council).valid)

      assert.equal(three.approval.signatures, 3)
      assert.isTrue(three.approval.complete)
      assert.isTrue(verifyAt(three.approval, three.council).valid)
      assert.notEqual(two.approval.txid, three.approval.txid)
    })

    it('should complete a 1-of-2 council with a single signature', () => {
      const { council, approval } = approvalFor({
        requiredSignatures: 1,
        totalKeys: 2,
        keyIndexes: [1]
      })

      assert.equal(approval.signatures, 1)
      assert.isTrue(approval.complete)
      assert.isTrue(verifyAt(approval, council).valid)
      assert.equal(council.redeemScript.slice(0, 2), '51')
    })

    it('should complete a 5-of-7 council at exactly five signatures', () => {
      const four = approvalFor({ requiredSignatures: 5, totalKeys: 7, keyIndexes: [0, 1, 2, 3] })
      const five = approvalFor({ requiredSignatures: 5, totalKeys: 7, keyIndexes: [0, 1, 2, 3, 4] })
      const six = approvalFor({ requiredSignatures: 5, totalKeys: 7, keyIndexes: [0, 1, 2, 3, 4, 5] })

      assert.equal(four.approval.signatures, 4)
      assert.isFalse(four.approval.complete)
      assert.isFalse(verifyAt(four.approval, four.council).valid)

      assert.equal(five.approval.signatures, 5)
      assert.isTrue(five.approval.complete)
      assert.isTrue(verifyAt(five.approval, five.council).valid)

      // Six keys: still exactly five signature pushes.
      assert.equal(six.approval.signatures, 5)
      assert.equal(six.approval.hex, five.approval.hex)
      assert.isTrue(verifyAt(six.approval, six.council).valid)
    })
  })

  describe('#multi-round signing (addCouncilSignatures)', () => {
    it('should complete a 2-of-3 AT in two rounds, byte-identical to one shot', () => {
      const council = mockData.council(2, 3)
      const utxos = [mockData.councilUtxo(council)]

      const round1 = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })
      assert.equal(round1.signatures, 1)
      assert.isFalse(round1.complete)

      const round2 = addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([1])
      })

      assert.equal(round2.signatures, 2)
      assert.isTrue(round2.signed)
      assert.isTrue(round2.complete)
      assert.deepEqual(round2.signedBy, [mockData.pubkeys[1]])
      assert.deepEqual(
        round2.signers,
        [mockData.pubkeys[0], mockData.pubkeys[1]].sort()
      )
      assert.isTrue(verifyAt(round2, council).valid)

      const oneShot = approvalFor({ keyIndexes: [0, 1] }).approval
      assert.equal(round2.hex, oneShot.hex)
      assert.equal(round2.txid, oneShot.txid)

      // On BCH the txid commits to the scriptSig, so the partially signed
      // round-1 txid is provisional: only the final txid is the AT's identity.
      assert.notEqual(round1.txid, round2.txid)
    })

    it('should accumulate three rounds on a 3-of-5 council', () => {
      const council = mockData.council(3, 5)
      const utxos = [mockData.councilUtxo(council)]

      let round = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })
      assert.equal(round.signatures, 1)
      assert.isFalse(round.complete)

      const counts = [1]
      for (const index of [1, 2]) {
        round = addCouncilSignatures({
          hex: round.hex,
          council,
          utxos,
          privKeys: mockData.signingKeys([index])
        })
        counts.push(round.signatures)
      }

      assert.deepEqual(counts, [1, 2, 3])
      assert.isTrue(round.complete)
      assert.isTrue(verifyAt(round, council).valid)

      const oneShot = approvalFor({ requiredSignatures: 3, totalKeys: 5, keyIndexes: [0, 1, 2] }).approval
      assert.equal(round.hex, oneShot.hex)
    })

    it('should reach a 5-of-7 threshold over two rounds of multiple signatures', () => {
      const council = mockData.council(5, 7)
      const utxos = [mockData.councilUtxo(council)]

      const round1 = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0, 1, 2]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })
      assert.equal(round1.signatures, 3)

      const round2 = addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([3, 4, 5])
      })

      // Threshold reached at 5; the sixth key in the round is dropped.
      assert.equal(round2.signatures, 5)
      assert.isTrue(round2.complete)
      assert.isTrue(verifyAt(round2, council).valid)
    })

    it('should be a no-op to sign again (double-sign) or once complete', () => {
      const council = mockData.council(2, 3)
      const utxos = [mockData.councilUtxo(council)]

      const round1 = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })

      // The same operator re-submits their signature: still one signature.
      const repeated = addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([0])
      })
      assert.equal(repeated.signatures, 1)
      assert.isFalse(repeated.complete)
      assert.equal(repeated.hex, round1.hex)

      // A third operator on a complete AT changes nothing.
      const complete = addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([1])
      })
      const extra = addCouncilSignatures({
        hex: complete.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([2])
      })
      assert.equal(extra.signatures, 2)
      assert.isTrue(extra.complete)
      assert.equal(extra.hex, complete.hex)
      assert.deepEqual(extra.signedBy, [])
      assert.deepEqual(
        extra.signers,
        [mockData.pubkeys[0], mockData.pubkeys[1]].sort()
      )
    })

    it('should accept a Transaction object as well as hex', () => {
      const council = mockData.council(2, 3)
      const utxos = [mockData.councilUtxo(council)]
      const round1 = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })

      const fromHex = addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: mockData.signingKeys([1])
      })
      const fromTx = addCouncilSignatures({
        tx: new bitcore.Transaction(round1.hex),
        council,
        utxos,
        privKeys: mockData.signingKeys([1])
      })

      assert.equal(fromTx.hex, fromHex.hex)
      assert.equal(fromTx.txid, fromHex.txid)
    })

    it('should guard against missing arguments and non-council signers', () => {
      const council = mockData.council(2, 3)
      const utxos = [mockData.councilUtxo(council)]
      const round1 = buildApprovalTransaction({
        utxid: mockData.UPDATE_TXID,
        utxos,
        council,
        privKeys: mockData.signingKeys([0]),
        referenceAddress: mockData.REFERENCE_ADDRESS
      })

      assert.throws(() => addCouncilSignatures({
        council,
        utxos,
        privKeys: mockData.signingKeys([1])
      }), /hex.*required/)

      assert.throws(() => addCouncilSignatures({
        hex: round1.hex,
        council,
        privKeys: mockData.signingKeys([1])
      }), /utxos \(or utxo\) is required/)

      assert.throws(() => addCouncilSignatures({
        hex: round1.hex,
        utxos,
        privKeys: mockData.signingKeys([1])
      }), /council must be the output of deriveCouncilAddress/)

      assert.throws(() => addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos: [{ txid: mockData.SECOND_FUNDING_TXID, vout: 0, satoshis: 200000 }],
        privKeys: mockData.signingKeys([1])
      }), /does not include the prevout/)

      assert.throws(() => addCouncilSignatures({
        hex: round1.hex,
        council,
        utxos,
        privKeys: [mockData.outsiderWif]
      }), /is not a council public key/)
    })
  })

  describe('#Approval Transaction structure (section 5)', () => {
    it('should freeze the OP_RETURN, dust output and change output shape', () => {
      const { council, approval } = approvalFor({ keyIndexes: [0, 1] })

      // vout[0]: OP_RETURN 'APPROVAL' <update txid> (ASCII, section 5.1).
      // OP_RETURN (6a) + push 'APPROVAL' (08 415050524f56414c) + push the
      // 64-character ASCII txid (40 + ASCII bytes). UPDATE_TXID is 'e' * 64,
      // so the ASCII bytes are 0x65 repeated 64 times.
      assert.equal(
        approval.tx.outputs[0].script.toHex(),
        '6a08415050524f56414c40' + '65'.repeat(64)
      )
      assert.equal(approval.tx.outputs[0].satoshis, 0)

      // vout[1]: the 546-sat dust output to the Reference Address.
      assert.equal(DUST_SATOSHIS, 546)
      assert.equal(approval.dust, 546)
      assert.equal(approval.tx.outputs[1].satoshis, 546)
      assert.equal(
        new bitcore.Address(approval.tx.outputs[1].script).toString(),
        mockData.REFERENCE_ADDRESS
      )

      // vout[2]: change back to the council P2SH address.
      assert.equal(approval.tx.outputs.length, 3)
      assert.equal(
        new bitcore.Address(approval.tx.outputs[2].script).toString(),
        council.address
      )

      // The AT approves exactly the UT txid and is deterministic.
      const record = parseApprovalRecord(approval.tx.outputs[0].script.toHex())
      assert.equal(record.word, 'APPROVAL')
      assert.equal(record.updateTxid, mockData.UPDATE_TXID)
      assert.equal(approval.updateTxid, mockData.UPDATE_TXID)

      const rebuilt = approvalFor({ keyIndexes: [0, 1] }).approval
      assert.equal(rebuilt.txid, approval.txid)
      assert.equal(rebuilt.hex, approval.hex)
    })

    it('should spend the council P2SH output (first vin)', () => {
      const { council, approval } = approvalFor({ keyIndexes: [0, 1] })

      assert.equal(approval.tx.inputs[0].prevTxId.toString('hex'), mockData.COUNCIL_FUNDING_TXID)
      assert.equal(approval.tx.inputs[0].outputIndex, 0)
      assert.equal(countMultisigSignatures(approval.tx.inputs[0].script.toHex()), 2)
      assert.equal(
        bitcore.Script.buildScriptHashOut(new bitcore.Script(council.redeemScript)).toHex(),
        council.scriptHex
      )
    })
  })
})
