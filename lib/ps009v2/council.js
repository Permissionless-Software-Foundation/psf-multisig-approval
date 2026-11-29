/*
  PS009 v2 - Council membership and P2SH multisig address derivation.

  Implements PS009 v2 section 2 ("Multisig construction"):

  - The council's P2SH multisig address is built from the current NFT-holder
    public keys.
  - The n-of-m threshold is chosen by the council and published in the
    registry policy (e.g. 3-of-5).
  - Public keys are compressed and **sorted lexicographically** before address
    derivation, so that any party recomputes the same address.

  This module is pure cryptography/encoding: it does not talk to a node and
  does not read the blockchain.

  https://github.com/Permissionless-Software-Foundation/specifications/blob/master/ps009-multisig-approval-v2.md
*/

import bitcore from '@chris.troutner/bitcore-lib-cash'

// Cashaddr prefixes used by BCH (mainnet and chipnet/testnet).
const CASHADDR_PREFIX = 'bitcoincash:'
const TESTNET_CASHADDR_PREFIX = 'bchtest:'
const TOKEN_AWARE_PREFIX = 'simpleledger:'

// Default network for address derivation. Overridable per call.
const NETWORK_NAMES = ['mainnet', 'testnet', 'chipnet']

// Resolve a network input (name or bitcore network object) to a bitcore
// network object, plus its cashaddr prefix.
function resolveNetwork (network) {
  if (!network) return { networkObj: bitcore.Networks.livenet, name: 'mainnet' }

  if (typeof network === 'string') {
    const name = network.toLowerCase()
    if (name === 'mainnet' || name === 'livenet') {
      return { networkObj: bitcore.Networks.livenet, name: 'mainnet' }
    }
    if (name === 'testnet' || name === 'chipnet' || name === 'test') {
      return { networkObj: bitcore.Networks.testnet, name: 'testnet' }
    }
    throw new Error(`Unsupported network: ${network}. Expected one of: ${NETWORK_NAMES.join(', ')}`)
  }

  if (network === bitcore.Networks.testnet) {
    return { networkObj: bitcore.Networks.testnet, name: 'testnet' }
  }

  if (network === bitcore.Networks.livenet) {
    return { networkObj: bitcore.Networks.livenet, name: 'mainnet' }
  }

  throw new Error('Unsupported network object. Use \'mainnet\', \'testnet\', or a bitcore Networks member.')
}

// Return the cashaddr prefix for a resolved network name.
function cashaddrPrefix (networkName) {
  return networkName === 'testnet' ? TESTNET_CASHADDR_PREFIX : CASHADDR_PREFIX
}

// Compressed public keys are 33 bytes: 0x02/0x03 followed by 32 bytes of X.
function isCompressedPubkeyHex (pubkey) {
  return typeof pubkey === 'string' && /^0[23][0-9a-fA-F]{64}$/.test(pubkey)
}

// Validate a public key and return its canonical (lowercase) hex form.
function validatePubkey (pubkey, index) {
  const where = `public key at index ${index}`

  if (typeof pubkey !== 'string') {
    throw new Error(`${where} must be a hex string`)
  }

  if (!isCompressedPubkeyHex(pubkey)) {
    throw new Error(`${where} must be a 33-byte compressed public key (02/03 + 64 hex chars), got: ${pubkey}`)
  }

  const canonical = pubkey.toLowerCase()

  // Let bitcore validate the curve point as well as the encoding.
  try {
    // eslint-disable-next-line no-new
    new bitcore.PublicKey(canonical)
  } catch (err) {
    throw new Error(`${where} is not a valid public key: ${pubkey}`)
  }

  return canonical
}

/*
  Derive the council's P2SH multisig address from operator public keys.

  Input:
    pubkeys             - array of compressed public key hex strings (any
                          order; they are sorted lexicographically here).
    requiredSignatures  - n in the n-of-m threshold. Defaults to
                          floor(m / 2) + 1 (the PS009 v1 "50% + 1" default),
                          but the council is expected to publish the real
                          threshold in the registry policy.
    network             - 'mainnet' (default) or 'testnet'.

  Output:
    {
      address,          // cashaddr P2SH address
      scriptHex,        // P2SH scriptPubKey hex (OP_HASH160 <hash> OP_EQUAL)
      redeemScript,     // n-of-m multisig redeem script hex
      publicKeys,       // sorted, canonical compressed public keys
      requiredSignatures,
      threshold,        // alias of requiredSignatures (spec wording)
      m, n,             // threshold / number of keys
      network
    }
*/
function deriveCouncilAddress (inObj = {}) {
  const { pubkeys } = inObj
  let { requiredSignatures } = inObj

  if (!Array.isArray(pubkeys) || pubkeys.length === 0) {
    throw new Error('pubkeys must be a non-empty array of compressed public key hex strings')
  }

  const { networkObj, name } = resolveNetwork(inObj.network)

  // Validate + canonicalize every key.
  const keys = pubkeys.map((pubkey, i) => validatePubkey(pubkey, i))

  // Reject duplicates: the same key twice would silently lower the effective
  // threshold and corrupt the m-of-n accounting.
  const seen = {}
  for (const key of keys) {
    if (seen[key]) {
      throw new Error(`Duplicate public key in council: ${key}`)
    }
    seen[key] = true
  }

  // PS009 v2 section 2: public keys are sorted lexicographically before
  // address derivation, so that every party recomputes the same address.
  // (Lowercase hex sorts identically to raw byte order.)
  const sortedKeys = keys.slice().sort()

  if (requiredSignatures === undefined || requiredSignatures === null) {
    requiredSignatures = Math.floor(sortedKeys.length / 2) + 1
  }

  if (!Number.isInteger(requiredSignatures)) {
    throw new Error('requiredSignatures must be an integer')
  }
  if (requiredSignatures < 1) {
    throw new Error('requiredSignatures must be at least 1')
  }
  if (requiredSignatures > sortedKeys.length) {
    throw new Error(`requiredSignatures (${requiredSignatures}) can not exceed the number of public keys (${sortedKeys.length})`)
  }

  // The multisig redeem script (sorted keys, in order).
  const redeemScript = bitcore.Script.buildMultisigOut(sortedKeys, requiredSignatures).toHex()

  // The P2SH address + locking script.
  const address = new bitcore.Address(sortedKeys, requiredSignatures, networkObj)
  const scriptHex = new bitcore.Script(address).toHex()

  return {
    address: address.toString(),
    scriptHex,
    redeemScript,
    publicKeys: sortedKeys,
    requiredSignatures,
    threshold: requiredSignatures,
    m: requiredSignatures,
    n: sortedKeys.length,
    network: name,
    cashaddrPrefix: cashaddrPrefix(name)
  }
}

// Derive the P2PKH cashaddr that corresponds to a compressed public key.
// Used by PS009 v2 section 6 step 7 ("each address listed in the JSON is
// generated from the given public key").
function deriveAddressFromPubkey (pubkey, inObj = {}) {
  const canonical = validatePubkey(pubkey, 0)
  const { networkObj } = resolveNetwork(inObj.network)
  const publicKey = new bitcore.PublicKey(canonical)
  const address = bitcore.Address.fromPublicKey(publicKey, networkObj)
  return address.toString()
}

// Normalize a BCH address so that two representations of the same address
// compare equal. Handles token-aware (`simpleledger:`) prefixes and case.
// Falls back to the trimmed, lowercased input when bitcore can not parse it
// (e.g. P2SH32 cashaddrs, which bitcore-lib-cash 8.25.x does not know about).
function normalizeAddress (address) {
  if (typeof address !== 'string' || address.length === 0) {
    throw new Error('address must be a non-empty string')
  }

  let candidate = address.trim()

  if (candidate.toLowerCase().startsWith(TOKEN_AWARE_PREFIX)) {
    candidate = CASHADDR_PREFIX + candidate.slice(TOKEN_AWARE_PREFIX.length)
  }

  try {
    return bitcore.Address.fromString(candidate).toString()
  } catch (err) {
    // P2SH32 addresses and other forms bitcore can not decode: compare the
    // lowercased string form with any known prefix.
    return candidate.toLowerCase()
  }
}

// Compare two BCH addresses after normalization.
function addressesEqual (a, b) {
  return normalizeAddress(a) === normalizeAddress(b)
}

export {
  CASHADDR_PREFIX,
  TESTNET_CASHADDR_PREFIX,
  TOKEN_AWARE_PREFIX,
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  isCompressedPubkeyHex,
  validatePubkey,
  normalizeAddress,
  addressesEqual,
  resolveNetwork,
  cashaddrPrefix
}

export default {
  deriveCouncilAddress,
  deriveAddressFromPubkey,
  normalizeAddress,
  addressesEqual
}
