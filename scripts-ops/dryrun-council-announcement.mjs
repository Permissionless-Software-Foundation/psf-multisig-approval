// Offline dry run for the council-signed PSP1 announcement + Approval flow.
//
// Fully offline: throwaway keys only, no wallet files, no network, no files
// written, no broadcast. Exits non-zero on any failed stage.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import bitcore from '@chris.troutner/bitcore-lib-cash'
import ps009v2 from '../lib/ps009v2/index.js'

const state = {}

function makeKey () {
  return new bitcore.PrivateKey(randomBytes(32).toString('hex'))
}

function addressOfScript (scriptHex) {
  try {
    const address = new bitcore.Address(new bitcore.Script(scriptHex))
    return address.toString()
  } catch (err) {
    return null
  }
}

function txDetails (complete, inObj) {
  const tx = new bitcore.Transaction(complete.hex)
  return {
    txid: complete.txid,
    hex: complete.hex,
    height: inObj.height,
    vin: [{
      txid: inObj.prevTxid,
      vout: inObj.prevVout,
      address: inObj.prevAddress,
      satoshis: inObj.prevSatoshis,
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

const stages = [
  {
    name: '1. derive 2-of-3 throwaway council',
    run: async () => {
      const keys = [makeKey(), makeKey(), makeKey()]
      const pubkeys = keys.map(key => key.publicKey.toString())
      const wifs = keys.map(key => key.toWIF())
      const council = ps009v2.deriveCouncilAddress({
        pubkeys,
        requiredSignatures: 2
      })
      assert.equal(council.requiredSignatures, 2)
      assert.equal(council.n, 3)
      assert.ok(council.address.startsWith('bitcoincash:p'))
      assert.ok(council.scriptHex.startsWith('a914'))
      assert.ok(council.redeemScript.startsWith('52'))
      assert.ok(council.redeemScript.endsWith('53ae'))

      const referenceKey = makeKey()
      state.keys = keys
      state.pubkeys = pubkeys
      state.wifs = wifs
      state.council = council
      state.referenceAddress = referenceKey.toAddress().toString()
      state.fields = {
        poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
        satsPerMb: 2000,
        validFromHeight: 920000,
        prevRegistryTxid: '0'.repeat(64),
        fee: 1000
      }
    }
  },
  {
    name: '2. build partial PSP1 announcement (op1)',
    run: async () => {
      const { council, fields } = state
      const utxo = {
        txid: 'a'.repeat(64),
        vout: 0,
        satoshis: 5000,
        script: council.scriptHex,
        address: council.address
      }
      state.announcementUtxo = utxo

      const partial = ps009v2.buildUpdateTransaction({
        poolCashAddr: fields.poolCashAddr,
        satsPerMb: fields.satsPerMb,
        validFromHeight: fields.validFromHeight,
        prevRegistryTxid: fields.prevRegistryTxid,
        inputs: [utxo],
        council,
        privKeys: [state.wifs[0]],
        changeAddress: council.address,
        fee: fields.fee
      })
      const signatures = ps009v2.countMultisigSignatures(partial.tx.inputs[0].script.toHex())
      assert.equal(signatures, 1)
      assert.equal(partial.signed, false)
      assert.equal(partial.mode, 'announcement')
      state.announcementPartial = partial
    }
  },
  {
    name: '3. complete PSP1 announcement (op2) + verify multisig spend',
    run: async () => {
      const { council, announcementUtxo, announcementPartial } = state
      const complete = ps009v2.addCouncilSignatures({
        hex: announcementPartial.hex,
        council,
        utxos: [announcementUtxo],
        privKeys: [state.wifs[1]]
      })
      assert.equal(complete.complete, true)
      assert.ok(complete.signatures >= 2)
      assert.equal(complete.signatures, 2)
      assert.equal(ps009v2.countMultisigSignatures(complete.tx.inputs[0].script.toHex()), 2)
      const verification = ps009v2.verifyMultisigSpend({
        txHex: complete.hex,
        inputIndex: 0,
        scriptPubKeyHex: council.scriptHex,
        satoshis: announcementUtxo.satoshis
      })
      assert.equal(verification.valid, true, verification.reason)
      state.announcementComplete = complete
      state.announcementTxid = complete.txid
    }
  },
  {
    name: '4. decode PSP1 announcement OP_RETURN',
    run: async () => {
      const { announcementComplete, fields, council } = state
      assert.equal(ps009v2.isPsP1Record(announcementComplete.hex), true)
      const record = ps009v2.parsePsP1Record(announcementComplete.hex)
      assert.ok(record)
      assert.equal(record.lokad, 'PSP1')
      assert.equal(record.version, 1)
      assert.equal(record.poolCashAddr, fields.poolCashAddr)
      assert.equal(record.satsPerMb, fields.satsPerMb)
      assert.equal(record.validFromHeight, fields.validFromHeight)
      assert.equal(record.prevRegistryTxid, fields.prevRegistryTxid)
      assert.equal(announcementComplete.tx.outputs[0].satoshis, 0)

      // Change goes back to the council P2SH address.
      const changeAddress = new bitcore.Address(announcementComplete.tx.outputs[1].script).toString()
      assert.equal(changeAddress, council.address)
    }
  },
  {
    name: '5. build + complete Approval Transaction (op1, op2)',
    run: async () => {
      const { council, announcementTxid, referenceAddress } = state
      const utxo = {
        txid: 'b'.repeat(64),
        vout: 0,
        satoshis: 20000,
        script: council.scriptHex,
        address: council.address
      }
      state.approvalUtxo = utxo

      const partial = ps009v2.buildApprovalTransaction({
        utxid: announcementTxid,
        utxos: [utxo],
        council,
        privKeys: [state.wifs[0]],
        referenceAddress,
        fee: 1000
      })
      assert.equal(partial.complete, false)
      assert.equal(partial.signatures, 1)

      const complete = ps009v2.addCouncilSignatures({
        hex: partial.hex,
        council,
        utxos: [utxo],
        privKeys: [state.wifs[1]]
      })
      assert.equal(complete.complete, true)
      assert.equal(complete.signatures, 2)

      const record = ps009v2.parseApprovalRecord(complete.hex)
      assert.ok(record)
      assert.equal(record.word, 'APPROVAL')
      assert.equal(record.updateTxid, announcementTxid)

      assert.equal(ps009v2.countMultisigSignatures(complete.tx.inputs[0].script.toHex()), 2)
      const verification = ps009v2.verifyMultisigSpend({
        txHex: complete.hex,
        inputIndex: 0,
        scriptPubKeyHex: council.scriptHex,
        satoshis: utxo.satoshis
      })
      assert.equal(verification.valid, true, verification.reason)

      assert.equal(complete.tx.outputs[1].satoshis, ps009v2.DUST_SATOSHIS)
      const dustAddress = new bitcore.Address(complete.tx.outputs[1].script).toString()
      assert.equal(dustAddress, referenceAddress)

      state.approvalComplete = complete
      state.approvalTxid = complete.txid
    }
  },
  {
    name: '6. validateApproval with mock membership (10-step checklist)',
    run: async () => {
      const {
        council,
        pubkeys,
        announcementComplete,
        announcementUtxo,
        announcementTxid,
        approvalComplete,
        approvalUtxo,
        approvalTxid,
        referenceAddress
      } = state

      const groupTokenId = 'ab'.repeat(32)
      const nfts = pubkeys.map((pubKey, i) => {
        const tokenId = (i + 1).toString(16).padStart(64, '0')
        return {
          tokenId,
          address: ps009v2.deriveAddressFromPubkey(pubKey),
          pubKey
        }
      })
      const membership = {
        groupTokenId,
        nfts,
        requiredSignatures: 2,
        multisigAddr: council.address,
        endorses: announcementTxid
      }
      const nftData = {}
      for (const nft of nfts) {
        nftData[nft.tokenId] = {
          tokenId: nft.tokenId,
          groupTokenId,
          holder: nft.address
        }
      }

      const announcementDetails = txDetails(announcementComplete, {
        height: 100,
        prevTxid: announcementUtxo.txid,
        prevVout: announcementUtxo.vout,
        prevAddress: council.address,
        prevSatoshis: announcementUtxo.satoshis
      })
      const approvalDetails = txDetails(approvalComplete, {
        height: 101,
        prevTxid: approvalUtxo.txid,
        prevVout: approvalUtxo.vout,
        prevAddress: council.address,
        prevSatoshis: approvalUtxo.satoshis
      })
      const txs = {
        [announcementTxid]: announcementDetails,
        [approvalTxid]: approvalDetails
      }

      const result = await ps009v2.validateApproval({
        atxid: approvalTxid,
        utxid: announcementTxid,
        psp1Txid: announcementTxid,
        council: {
          groupTokenId,
          requiredSignatures: 2,
          address: council.address
        },
        referenceAddress,
        psp1FromChain: async (txid) => txs[txid.toLowerCase()] || null,
        getTx: async (txid) => txs[txid.toLowerCase()] || null,
        getCidData: async () => membership,
        getNft: async (tokenId) => nftData[tokenId] || null,
        updateData: membership
      })

      assert.equal(result.valid, true, JSON.stringify(result.errors))
      assert.deepEqual(result.checks.map(check => check.step), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    }
  }
]

let failed = false
let passed = 0

for (const stage of stages) {
  try {
    await stage.run()
    passed++
    console.log(`PASS ${stage.name}`)
  } catch (err) {
    failed = true
    console.log(`FAIL ${stage.name}: ${err && err.message ? err.message : err}`)
  }
}

const verdict = !failed && passed === stages.length
console.log(`\nVerdict: ${verdict ? 'PASS' : 'FAIL'} (${passed}/${stages.length} stages passed)`)
if (!verdict) process.exit(1)
