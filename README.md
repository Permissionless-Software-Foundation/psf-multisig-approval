# psf-multisig-approval

This is an npm library for node.js. It implements the [PS009 specification for multisignature approval](https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps009-multisig-approval.md). The main consumers of this library is the [psffpp](https://github.com/Permissionless-Software-Foundation/psffpp) library and various [Cash Stack](https://cashstack.info) infrastructure.

As of **v3.0.0** this package also ships a **PS009 v2 (revision 2)** reference implementation: the Update/Approval transaction workflow scoped to the [File Pinning Protocol (PS010)](https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps010-file-pinning-protocol.md), where the approved datum is the on-chain `PSP1` registry record (`satsPerMb` + pool payout address) and council membership is proven by SLP NFTs. The PS009 v1 class API documented below is unchanged; the v2 surface is exported alongside it (see [PS009 v2 reference implementation](#ps009-v2-reference-implementation)). There is no PSF token anywhere in v2.

## Instancing Library
This library depends on [minimal-slp-wallet](https://www.npmjs.com/package/minimal-slp-wallet). An instance of that library is expected to be injected into this this one when instantiated. Here is an example:

```javascript
const SlpWallet = require('minimal-slp-wallet')
const MultisigApproval = require('psf-multisig-approval')

async function start() {
  // Instance the BCH wallet
  const wallet = new SlpWallet(undefined, {
    interface: 'consumer-api',
    restURL: 'https://free-bch.fullstack.cash'
  })
  await wallet.initialize()

  // Instance this library
  const ps009 = new MultisigApproval({wallet})
}
start()
```

## Get NFT Holder Information
PS009 uses NFTs as 'homing beacons'. It generates a multisignature wallet from the public keys of the NFT holders. Finding the addresses and public keys of the NFT holders is a foundational feature of the protocol. All NFTs are connected by the Group Token ID that generated them.

If the holder of the NFT has not made any transactions, then their public key will not be on the blockchain. In that case, the NFT and address will be added to the `keysNotFound` array. Those holders will not be included in the multisignature wallet.

```javascript
const groupTokenId = '8e8d90ebdb1791d58eba7acd428ff3b1e21c47fb7aba2ba3b5b815aa0fe7d6d5'

const result = await ps009.getNftHolderInfo(groupTokenId)
console.log(result)

/*
{
  keys: [
    {
      addr: 'bitcoincash:qz4zsa22glal5c4jqm748xge657gwuw2d5t9nvg64p',
      pubKey: '021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259',
      nft: 'e86164aaa06efac1d6453951f67beafe042f0bceb9312845a95355b1e93aa846'
    },
    {
      addr: 'bitcoincash:qpfvh07mdt7yq5czndaz5qq4g9q3m87qpspy7xaxgu',
      pubKey: '0361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb2674',
      nft: 'da7ccbd5e24e468c9e7402489ca9148b5e76e588b73cc4aa4bbf1ca41d5808ab'
    },
    {
      addr: 'bitcoincash:qpsxtzaa7rg677akcc2znpenpsy5jr2ygywmfd45p2',
      pubKey: '03b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae91',
      nft: '0ec318bede8c2f229db840a24cb63d662ad91e8e6c840e46e6a8ff2d173049ce'
    },
    {
      addr: 'bitcoincash:qqk3aczzggvxnfm7rwm0f9yz20yr00dmpv2f3tasdr',
      pubKey: '033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246',
      nft: '51624e772adafd7c6a9da38774e4f654282199bd5402e049ee087fc2bd900882'
    },
    {
      addr: 'bitcoincash:qpszha37cjn6n83hpxn7zz5ndaa35vygtcgslxhpuc',
      pubKey: '024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f',
      nft: 'e70cc72eeb15c82e96b1f8127d3b138b2fc8ea101fe9c62302ec641c05d4b97d'
    }
  ],
  keysNotFound: []
}
*/
```

## Get an Approval Transaction
This function will take a BCH address as input. It will search the transaction history for the address, and will return an object for the first `APPROVAL` transaction that it finds. If it can't find one, it will return null.

```javascript
const address = 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'

const result = await ps009.getApprovalTx({address})
console.log(result)

/*
  {
    approvalTxid: 'a63f9fbcc901316e6e89f5a8caaad6b2ab268278b29866c6c22088bd3ab93900',
    updateTxid: 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f',
    approvalTxDetails: {
      txid: 'a63f9fbcc901316e6e89f5a8caaad6b2ab268278b29866c6c22088bd3ab93900',
      vin: [ [Object] ],
      vout: [ [Object], [Object], [Object] ],
      ...
      isValidSlp: false
    },
    opReturn: 'j\x07APPROVE@f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f'
  }
*/
```

## Get an Update Transaction

An *approval* transaction will point to an *update* transaction with its OP_RETURN output. This function is used to retrieve and decode that update transaction. Given a TXID, it will return details from the transaction, including the IPFS CID and timestamp stored in the update transactions OP_RETURN output.

```javascript
const txid = 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f'

const result = await uut.getUpdateTx({ txid })
console.log(result)

/*
  {
    cid: 'bafybeib5d6s6t3tq4lhwp2ocvz7y2ws4czgkrmhlhv5y5aeyh6bqrmsxxi',
    ts: 1676560247168,
    txid: 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f',
    txDetails: {
      txid: 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f',
      hash: 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f',
      vin: [ [Object] ],
      vout: [ [Object], [Object], [Object], [Object] ],
      ...
      isValidSlp: false
    }
  }

*/
```

## Get IPFS CID Data

The update transaction will reference an IPFS CID. That data will need to be retrieved from an IPFS gateway. The default gateway can be overwritten when this library is instantiated.

```javascript
// Instance this library and overwrite the default IPFS gateway
const ps009 = new MultisigApproval({
  wallet,
  ipfsGateway: 'https://pin.fullstack.cash'
})

const cid = 'bafybeib5d6s6t3tq4lhwp2ocvz7y2ws4czgkrmhlhv5y5aeyh6bqrmsxxi'

const updateData = await ps009.getCidData({cid})
console.log(updateData)

/*
  {
    groupId: '8e8d90ebdb1791d58eba7acd428ff3b1e21c47fb7aba2ba3b5b815aa0fe7d6d5',
    keys: [
      {
        addr: 'bitcoincash:qz4zsa22glal5c4jqm748xge657gwuw2d5t9nvg64p',
        pubKey: '021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259',
        nft: 'e86164aaa06efac1d6453951f67beafe042f0bceb9312845a95355b1e93aa846'
      },
      {
        addr: 'bitcoincash:qpfvh07mdt7yq5czndaz5qq4g9q3m87qpspy7xaxgu',
        pubKey: '0361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb2674',
        nft: 'da7ccbd5e24e468c9e7402489ca9148b5e76e588b73cc4aa4bbf1ca41d5808ab'
      },
      {
        addr: 'bitcoincash:qpsxtzaa7rg677akcc2znpenpsy5jr2ygywmfd45p2',
        pubKey: '03b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae91',
        nft: '0ec318bede8c2f229db840a24cb63d662ad91e8e6c840e46e6a8ff2d173049ce'
      },
      {
        addr: 'bitcoincash:qqk3aczzggvxnfm7rwm0f9yz20yr00dmpv2f3tasdr',
        pubKey: '033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246',
        nft: '51624e772adafd7c6a9da38774e4f654282199bd5402e049ee087fc2bd900882'
      },
      {
        addr: 'bitcoincash:qpszha37cjn6n83hpxn7zz5ndaa35vygtcgslxhpuc',
        pubKey: '024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f',
        nft: 'e70cc72eeb15c82e96b1f8127d3b138b2fc8ea101fe9c62302ec641c05d4b97d'
      }
    ],
    walletObj: {
      address: 'bitcoincash:pqntzt6wcp38h8ud68wjnwh437uek76lhvhlwcm4fj',
      scriptHex: 'a91426b12f4ec0627b9f8dd1dd29baf58fb99b7b5fbb87',
      publicKeys: [
        '021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259',
        '0361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb2674',
        '03b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae91',
        '033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246',
        '024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f'
      ],
      requiredSigners: 3
    },
    multisigAddr: 'bitcoincash:pqntzt6wcp38h8ud68wjnwh437uek76lhvhlwcm4fj',
    p2wdbWritePrice: 0.08335233
  }
*/
```

## Validate an Approval Transaction
After data about the approval and update transactions have been retrieved, it's important to validate that the approval transaction is valid and has not been faked. This function will return either `true` or `false` depending on the result of testing the transaction validity.

```javascript
const address = 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'
const approvalObj = await ps009.getApprovalTx({ address })

const txid = 'f8ea1fcd4481adfd62c6251c6a4f63f3d5ac3d5fdcc38b350d321d93254df65f'
const updateObj = await ps009.getUpdateTx({ txid })

const cid = 'bafybeib5d6s6t3tq4lhwp2ocvz7y2ws4czgkrmhlhv5y5aeyh6bqrmsxxi'
const updateData = await ps009.getCidData({ cid })

const inObj = { approvalObj, updateObj, updateData }
const result = await ps009.validateApproval(inObj)
console.log(result)

/*
  true
*/
```

## PS009 v2 reference implementation

Spec: [ps009-multisig-approval-v2.md](https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps009-multisig-approval-v2.md)
(PS009-R2, draft 2.0.0). The `PSP1` record layout is fixed by
[PS010 section 4.1](https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps010-file-pinning-protocol.md).

This is a **reference-first** implementation: it implements the consensus rules
and byte layouts faithfully and is testable against spec vectors, but it makes no
network calls of its own. Chain reads, IPFS fetches and NFT lookups are injected
providers. It is a pure library: no broadcasting, no wallet, no IPFS, no listeners.

The v2 surface is available two ways:

```javascript
// ESM
import MultisigApproval, { ps009v2 } from 'psf-multisig-approval'
import { deriveCouncilAddress, validateApproval } from 'psf-multisig-approval'

// The v1 class remains the default export
const ps009 = new MultisigApproval({ wallet })
```

### Council address (section 2)

Compressed operator public keys are sorted lexicographically and turned into an
n-of-m P2SH multisig address, so every party recomputes the same address:

```javascript
import { deriveCouncilAddress } from 'psf-multisig-approval'

const council = deriveCouncilAddress({
  pubkeys: [
    '021ca211a04a1d489ae77e01c28c97b02e733893890fda00a359ca8956c2e0d259',
    '0361fd21512b9072e8f6b984d9b04c57e5779867c2ad002999372268770fcb2674',
    '03b9bdc40c478ab0536be29c368b26c48a5e8d6867fc34b77c727ab690365aae91',
    '033c930d4cff4ba68a70f7a21443e20ad4176173380d21f8c3ce27f7ce947f3246',
    '024be54accec310c2636140336ae548d610ba9b7ce300b3f42494b4a6f2963731f'
  ],
  requiredSignatures: 3
})
// council.address      -> 'bitcoincash:pqntzt6wcp38h8ud68wjnwh437uek76lhvhlwcm4fj'
// council.scriptHex    -> P2SH scriptPubKey (a914...87)
// council.redeemScript -> sorted 3-of-5 multisig redeem script
```

### PSP1 registry record (PS010 section 4.1)

```javascript
import { encodePsP1, parsePsP1Record } from 'psf-multisig-approval'

const record = encodePsP1({
  poolCashAddr: 'bitcoincash:pzypdf3wv89zy75mvjj4aetn63nq8sc3cufmnkzzjq',
  validFromHeight: 920000,
  satsPerMb: 2000,
  prevRegistryTxid: '00'.repeat(32)   // genesis
})
// record.scriptHex is the exact vout[0] scriptPubKey bytes

parsePsP1Record(record.scriptHex)
// { version: 1, poolCashAddr, validFromHeight, satsPerMb, prevRegistryTxid, ... }
```

`validFromHeight` and `satsPerMb` are uint64 **little-endian** (always 8 bytes).
`prevRegistryTxid` is 32 raw bytes in Bitcoin **internal byte order**; the codec
takes and returns the displayed txid and reverses it, matching PS010's
implementation note. Unknown versions and truncated pushes are rejected.

The append-only chain rule (PS010 section 4.3) and the epoch interval (section
4.4) are checked by two pure helpers — useful for a registry sync that has to
reject gaps, forks, duplicates and re-announcements:

```javascript
import { validateRegistryChain, resolveRegistryEpoch } from 'psf-multisig-approval'

// epochs, oldest first: { txid, record | scriptHex }
const chain = validateRegistryChain([
  { txid: genesisTxid, record: genesisRecord },
  { txid: secondTxid, record: secondRecord }
])
// { valid, length, epochs, errors: [{ index, code, txid, message }] }
// codes: ERR_REGISTRY_GENESIS_PREV_NONZERO, ERR_REGISTRY_CHAIN_MISMATCH,
//        ERR_REGISTRY_DUPLICATE_TXID, ERR_REGISTRY_HEIGHT_NOT_INCREASING,
//        ERR_REGISTRY_NOT_PSP1, ERR_REGISTRY_TXID_MISSING

resolveRegistryEpoch({ chain, height: 920600 })
// { epoch, index, validFromHeight, nextHeight } | null
// epoch i covers [H_i, H_{i+1}); the latest epoch extends to +infinity and
// resolution is a function of block height only.
```

### Update and Approval transactions (sections 4 and 5)

```javascript
import { buildUpdateTransaction, buildApprovalTransaction } from 'psf-multisig-approval'

// Update Transaction: OP_RETURN { cid, endorses, ts } in vout[0], from a P2PKH.
const update = buildUpdateTransaction({
  cid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
  endorses: announcementTxid,          // the PSP1 announcement being approved
  ts: 1770000000000,
  inputs: [{ txid, vout, satoshis, script, address }],
  privKeys: [wif],
  changeAddress: 'bitcoincash:...'
})

// Approval Transaction: OP_RETURN APPROVAL <updateTxid> in vout[0],
// 546 sats to vout[1] (Reference Address), change back to the council P2SH.
const approval = buildApprovalTransaction({
  utxid: update.txid,
  utxos: [{ txid, vout, satoshis }],   // council P2SH UTXOs
  council,                             // from deriveCouncilAddress()
  privKeys: [wif1, wif2],              // n-of-m subset; fewer -> partial tx
  referenceAddress: 'bitcoincash:qrwe6kxhvu47ve6jvgrf2d93w0q38av7s5xm9xfehr'
})
// approval.hex, approval.txid, approval.complete, approval.signatures,
// approval.signedBy, approval.signers
```

Passing the PSP1 epoch fields instead of `cid` to `buildUpdateTransaction()`
builds the `PSP1` announcement transaction itself (the record the Update
Transaction endorses), signed from a council UTXO.

### Council signing (sections 5 and 6 step 9)

An Approval Transaction is signed by a subset of the council. Only council
public keys are accepted — a key that is not on the council throws rather than
being silently dropped, a repeated key is idempotent (double-sign adds one
signature), and signatures are capped at the threshold `n` (extra keys are
dropped, never serialized past `n`). `approval.signedBy` lists the keys that
signed in that call and `approval.signers` lists every key with a signature.

Because the council does not share a machine, a partially signed AT can be
handed to the next operator. `addCouncilSignatures()` re-attaches the prevouts,
recovers the existing signatures, and adds this round's; the result is
byte-identical to signing with the union of the keys in one shot:

```javascript
import { addCouncilSignatures } from 'psf-multisig-approval'

const round1 = buildApprovalTransaction({
  utxid: update.txid, utxos, council, privKeys: [wif1], referenceAddress
})
// round1.signatures === 1, round1.complete === false

const round2 = addCouncilSignatures({
  hex: round1.hex,
  council,
  utxos,                    // the same prevouts (prevout amount is required)
  privKeys: [wif2]
})
// round2.signatures === 2, round2.complete === true, 2-of-3 threshold met
```

Note that on BCH the txid commits to the scriptSigs: a partially signed AT has a
provisional txid, and only the final (fully signed) txid is the transaction's
identity.

### Validation (section 6)

`validateApproval()` runs all ten section 6 steps. It never touches the network:
every chain/IPFS lookup is an injected provider, and a missing provider is a
validation failure (fail closed), not a silent pass.

```javascript
const result = await validateApproval({
  atxid: approvalTxid,
  utxid: updateTxid,
  psp1Txid: announcementTxid,
  council: {
    groupTokenId: '8e8d90eb...',       // expected council Group Token
    requiredSignatures: 3,            // published n-of-m threshold
    address: 'bitcoincash:pq...'      // optional: assert the recomputed address
  },
  referenceAddress: 'bitcoincash:qrwe...',

  // Injected providers (all optional except psp1FromChain once supplied):
  psp1FromChain: async (txid) => txDetails,
  getTx: async (txid) => txDetails,
  getTxHistory: async (address) => [{ tx_hash, height }],
  getCidData: async (cid) => membershipJson,
  getNft: async (tokenId) => ({ tokenId, groupTokenId, holder }),
  wasNftHeldBy: async ({ tokenId, address }) => true   // historical NFT holding
})

// { valid: true, errors: [], checks: [...10 steps...], epoch: {...}, council: {...} }
// or
// { valid: false, errors: [{ step, code, message }], ... }
```

Each failure carries a stable `code` distinguishable per step, e.g.
`PSP1_READ_FAILED`, `HEIGHT_NOT_MONOTONIC`, `AT_REFERENCES_DIFFERENT_UPDATE`,
`GROUP_TOKEN_MISMATCH`, `NFT_NOT_IN_GROUP`, `ADDRESS_PUBKEY_MISMATCH`,
`NFT_NOT_HELD`, `INSUFFICIENT_SIGNATURES`, `ENDORSES_MISMATCH`,
`PSP1_FIRST_VIN_NOT_COUNCIL` (PS010 F9). Signature checks use the BCH script
interpreter against the recomputed multisig redeem script, so "n-of-m" is
cryptographically verified, not merely counted.

See `lib/ps009v2/` for the implementation and `test/unit/ps009v2-*.js` for the
spec byte-layout vectors, the council-boundary vectors (n-of-m derivation,
signing rounds, registry epochs) and the full Update → Approval → validate flow.

# License
[MIT](LICENSE.md)
