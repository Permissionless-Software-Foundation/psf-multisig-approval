/*
  PS009 v2 (Multisig Rate Approval, revision 2) - reference implementation.

  Spec: https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps009-multisig-approval-v2.md

  This namespace is the PS009 v2 surface:

    deriveCouncilAddress()        - section 2: sorted compressed pubkeys -> P2SH n-of-m
    encodePsP1() / parsePsP1Record() - PS010 section 4.1 PSP1 announcement codec
    buildUpdateTransaction()      - section 4: Update Transaction (or PSP1 announcement)
    buildApprovalTransaction()    - section 5: Approval Transaction (APPROVAL + UT txid)
    parseApprovalRecord()         - section 5: read an Approval Transaction
    validateApproval()            - section 6: the ten-step validation checklist

  The old (PS009 v1) `MultisigApproval` class remains the package default
  export; this object is exported alongside it as `ps009v2`.
*/

import {
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  normalizeAddress,
  addressesEqual
} from './council.js'

import {
  PSP1_LOKAD,
  PSP1_DETECTION_PREFIX,
  ZERO_TXID,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record
} from './psp1-codec.js'

import {
  buildUpdateOpReturn,
  parseUpdateRecord,
  buildUpdateTransaction
} from './update.js'

import {
  APPROVAL_WORD,
  DUST_SATOSHIS,
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildApprovalTransaction
} from './approval.js'

import { validateApproval, normalizeMembership } from './validate.js'
import { countMultisigSignatures, verifyMultisigSpend } from './signatures.js'

const ps009v2 = {
  // Section 2 - council membership.
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  normalizeAddress,
  addressesEqual,

  // PS010 section 4.1 - PSP1 registry record.
  PSP1_LOKAD,
  PSP1_DETECTION_PREFIX,
  ZERO_TXID,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record,

  // Section 4 - Update Transaction.
  buildUpdateOpReturn,
  parseUpdateRecord,
  buildUpdateTransaction,

  // Section 5 - Approval Transaction.
  APPROVAL_WORD,
  DUST_SATOSHIS,
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildApprovalTransaction,

  // Section 6 - validation.
  validateApproval,
  normalizeMembership,
  countMultisigSignatures,
  verifyMultisigSpend
}

export {
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  normalizeAddress,
  addressesEqual,
  PSP1_LOKAD,
  PSP1_DETECTION_PREFIX,
  ZERO_TXID,
  encodePsP1,
  isPsP1Record,
  parsePsP1Record,
  buildUpdateOpReturn,
  parseUpdateRecord,
  buildUpdateTransaction,
  APPROVAL_WORD,
  DUST_SATOSHIS,
  buildApprovalOpReturn,
  parseApprovalRecord,
  buildApprovalTransaction,
  validateApproval,
  normalizeMembership,
  countMultisigSignatures,
  verifyMultisigSpend
}

export default ps009v2
