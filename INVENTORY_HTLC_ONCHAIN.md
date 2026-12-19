# Document exchange HTLC — on-chain reference

This supplements [PAYMENTS_PROTOCOL.md](PAYMENTS_PROTOCOL.md). A priced document is sold through a **document exchange** (`@fabric/core` `types/documentExchange`, run by the Hub's Peer). On the L1 rail the buyer pays a P2TR HTLC, and the Hub claims it on its own.

## Output structure

- **Internal key (NUMS):** fixed x-only pubkey `50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0` (`TAPROOT_INTERNAL_NUMS` in `@fabric/core/types/policy`). Key-path spends are not used.
- **Script tree (two tapleaves):**
  1. **Claim (seller):** `OP_SHA256 <32-byte hash> OP_EQUALVERIFY <seller_xonly_32> OP_CHECKSIG`.
     Witness: `[schnorr_sig, preimage_32, claimScript, controlBlock]`.
  2. **Refund (buyer):** `<lockheight> OP_CHECKLOCKTIMEVERIFY OP_DROP <buyer_xonly_32> OP_CHECKSIG`.
     The spending tx's **nLockTime** must be ≥ `lockheight` (block height).

Construction is `@fabric/core/types/htlc` (`new Htlc({ network, claimPubkey, refundPubkey, paymentHash, refundLocktime })`).

## Terms

The seller's Peer quotes signed exchange terms: `seller` and `buyer` keys, `paymentHashHex`, `priceSats`, and `refundLocktime`. The Hub sets the refund height to the chain tip plus 144 blocks and keeps it current on each block. The secret behind `paymentHashHex` belongs to this exchange alone. The buyer gets the document re-keyed inside the exchange, so no key the Hub stores is ever revealed, and one sale tells nothing about another.

## Seller side (automatic)

When the buyer's Peer says its HTLC is funded (`documentExchangeFunded`, rail `htlc`), the Hub:

1. Rebuilds the HTLC from the terms and refuses terms naming another seller key.
2. Reads the funding output with `getrawtransaction` and checks that it pays the HTLC address at least `priceSats`, with at least one confirmation (`Htlc.claimRefusal`) and more than `Htlc.CLAIM_SAFETY_BLOCKS` before the refund lock. A notice that fails these checks is kept and checked again on each block. One that is still unconfirmed inside the margin is given up, and nothing is revealed.
3. Takes the secret from the Peer (`documentExchangePreimage`), saves it with the claim, reveals it to the buyer (`revealDocumentExchange`), and claims the coin to a new Hub wallet address (Taproot, else segwit). The fee comes from the wallet's fee estimate and stays within the sale.
4. Follows the claim on each block until it confirms: it rebroadcasts a dropped claim and raises the fee near the refund lock.

Claims live in `stores/hub/bitcoin/exchange-claims.json`. Each one keeps its secret, because a finished exchange leaves the Peer but its coin stays on chain until claimed. Open exchanges are saved in `stores/hub/fabric/document-exchanges.json` and restored at start. The admin RPC **`ListDocumentExchanges`** lists both, without secrets or transaction hex. Funding and claim transactions are labelled `inventory_htlc` and `inventory_htlc_claim` in the wallet ledger.

Channel-rail exchanges settle through the channel book (`preimageFor`); the Hub does not offer the credit rail.

## Buyer side

The Hub buys through the market agent: `POST /services/market/agent/wants` (admin token; the agent must be enabled; refused on mainnet), or `node scripts/documents.js buy`. The agent opens the exchange, funds the HTLC, and stores the document as `documents/<sha256>.json` once every blob opens.

## Buyer refund

After the chain reaches `refundLocktime`, the buyer spends through the refund leaf with its own key and `nLockTime = refundLocktime`.

## Legacy inventory HTLC settlements

The earlier sale (static content key as the HTLC preimage, `ConfirmInventoryHtlcPayment`, `HTLC_KEY_REVEAL`, `ClaimInventoryHtlcOnChain`, `PayInventoryHtlc`, `RefundInventoryHtlc`) has been removed. A settlement still open from it is claimed or refunded by hand. Its record stays in `stores/hub/bitcoin/inventory-htlc.json` (seller: `preimageHex`, scripts, `fundedTxid`) and `stores/hub/bitcoin/inventory-purchases.json` (buyer: refund script and lock). Build the spend with `@fabric/core/types/htlc` (`prepareClaimPsbt` / `signClaim`, or the refund equivalents). A document sealed under that sale has no `documents/<id>.sealed` keys file, so the Hub can no longer list it at a price. Publish it again from its plaintext.

## Verification vs spend

`VerifyBitcoinL1Payment` and `GET /services/bitcoin/transactions/:txid?address=&amountSats=` still check that a transaction pays an address. The exchange claim runs its own check (step 2 above) before revealing anything.
