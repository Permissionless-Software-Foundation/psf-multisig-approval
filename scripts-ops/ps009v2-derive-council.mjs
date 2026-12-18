// PS009 v2 council derivation — Chris-approved 2026-12-18 (turn f2732544):
// same three pubkeys as the M12 pools (op1 sam-ops / op2 devops / op3 Chris),
// threshold 2-of-3 (pools pattern: op1+op2 sign settlements, op3 emergency).
// READ-ONLY: derives and prints the council P2SH; funds nothing.
import { deriveCouncilAddress } from '../lib/ps009v2/index.js'

const poolPubkeys = [
  '023f69127cbfa511ab771bd7ee7930739106a733755da0f096a34c0859b91c4fad', // op1 sam-ops
  '02b11781201b6fe79ff547258b5cbf8cb313d9e21ea1731e4da7209ec8c3e708ab', // op2 devops
  '029239557ed505f04c8558cff804f8dca9ffe29d3bf0cc0104af6e2769bf6560c9', // op3 Chris
]
const council = deriveCouncilAddress({ pubkeys: poolPubkeys, requiredSignatures: 2 })
console.log(JSON.stringify({
  pubkeys: poolPubkeys,
  requiredSignatures: 2,
  address: council.address,
  scriptHex: council.scriptHex,
  redeemScript: council.redeemScript,
}, null, 2))
