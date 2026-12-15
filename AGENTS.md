# hub.fabric.pub — Agent Guidelines

### Release posture
- **Target:** `0.1.0-RC1` (coordinated with `@fabric/core` / `@fabric/http`).
- **Gate:** `npm run ci` (build + unit). Optional E2E only when asked.
- **Do not expand RC scope** (new payment rails, broad UI redesign) without owner
  go-ahead. Prefer `docs/PRODUCTION.md` + `docs/RELEASE_CHECKLIST.md` over
  inventing ship work from the architecture dump below.

## Project Overview
`hub.fabric.pub` is the Fabric rendezvous hub and browser gateway. It runs a Fabric peer node, exposes HTTP/WebSocket APIs, and serves a React UI for operators.

**HTML-only / CDN:** serving `assets/` without `scripts/hub.js` is a supported UI mode. The SPA classifies `GET /settings` (JSON vs HTML/CDN protection) in `functions/hubClientEnvironment.js` and shows only client-exclusive features until Hub HTTP is present. Do not hide operator chrome when that probe is Hub JSON. **Public visitors** (no enrolled Fabric identity) use `functions/hubPublicVisitor.js`: TopPanel / Settings / Features strip operator cards; operator routes stay behind `PublicVisitorGate`. Point a CDN build at live Hubs with **`window.FABRIC_HUB_SEEDS`** (or env **`FABRIC_HUB_SEEDS`**) so the client can `OPTIONS /` those origins, join their WebRTC mesh, probe `GET /services/peering`, and list Documents from peer inventories. **`/downloads`** is always available: it browses `assets/downloads/index.json` (generated at build) and serves installer files as static assets. **Passport sign-in is not a CDN goal** — it needs a live Hub's `/sessions` on its own pinned origin; HTML-only Identity offers local seed create/restore only.

Primary responsibilities:
- peer discovery and connection brokerage
- websocket JSON-RPC bridge for browser clients
- WebRTC coordination for browser peer mesh
- document storage/publication and activity relay
- Bitcoin regtest operations and debugging surfaces
- optional Payjoin (BIP77) deposit negotiation flow

**Distributed execution (design):** multi-operator contracts, **Federation**-signed epochs, **Beacon**, threshold signing rounds, and Bitcoin anchoring are described in **[docs/DISTRIBUTED_CONTRACT_EXECUTION.md](docs/DISTRIBUTED_CONTRACT_EXECUTION.md)**. **Code map** (sidechain scan, execution contracts, Fabric `SidechainGenesis` example test, playnet scripts): **[docs/SIDECHAIN_AND_EXECUTION_INDEX.md](docs/SIDECHAIN_AND_EXECUTION_INDEX.md)**. **Federated settlement** (explicit reserve / peg tracks F0+): **[docs/FEDERATED_SETTLEMENT.md](docs/FEDERATED_SETTLEMENT.md)**; deploy ladder: **[docs/FEDERATION_DEPLOYMENT.md](docs/FEDERATION_DEPLOYMENT.md)**.

## Recent Work (Important)
Recent architecture work concentrated on Bitcoin and Payjoin:

- Added modular `services/payjoin.js` using Fabric types:
  - `Actor` for deterministic IDs
  - `Tree` for merkle roots over sessions/proposals/events
  - `Filesystem` persistence under `payjoin/`
- Wired Payjoin throughout Hub:
  - HTTP under **`/services/payjoin`** (mirrors: **`/payments/payjoin`**, legacy **`/services/bitcoin/payjoin`**): **GET** `/` (capabilities), **GET|POST** `/sessions` (list | create deposit session), **GET** `/sessions/:id`, **POST** `/sessions/:id/proposals` (BIP78 `text/plain` or JSON), experimental **`/mailboxes`** (BIP77 Hub-local async); absolute BIP21 `pj=` via **`payjoin.publicOrigin`** / `FABRIC_HUB_PUBLIC_ORIGIN`.
  - JSON-RPC methods (`GetPayjoinStatus`, `CreatePayjoinDeposit`, etc.)
  - session/proposal lifecycle persisted to disk
  - **Receiver contribution (BIP78):** `POST /services/payjoin/sessions/:id/contribute` (alias `…/acp-hub-boost`) adds one Hub wallet coin, raises the receive output, signs only the Hub input; the sender re-signs `SIGHASH_ALL` (`functions/payjoinReceiverContribution.js`). Zero-fee originals are refused.
  - **Security model + internal Payjoin:** [docs/PAYJOIN.md](docs/PAYJOIN.md). The Hub contributes only to addresses its wallet owns (`requireOwnedReceiveAddress`, fails closed), one coin per session, seen inputs refused, fallback original broadcast + coin unlock after `fallbackAfterSeconds`; anonymous sessions never get a coin and anonymous reads get the payer view. **Internal Payjoin** (`payjoin.internal.enable`, **`FABRIC_PAYJOIN_INTERNAL=1`**, off by default): the Hub wallet pays BIP21 `pj=` through BIP78 (`functions/payjoinHubSender.js`; a failed proposal fails the send, nothing broadcast) at **`/services/payjoin/sends`**; operations registry `functions/payjoinInternalOperations.js` (`walletSend`, `distributeInvoice` implemented; others stub / not applicable); `pj=` endpoint policy `functions/payjoinEndpointPolicy.js`.
  - **Taproot receive template:** `hub_taproot_v2` (operator key path + federation reserve leaf) for new sessions; legacy `joinmarket_taproot_v1` still accepted. It is a Hub-custody receive address, **not JoinMarket**. Off mainnet a missing federation key is a random saved placeholder (`payjoin/federation-placeholder.json`, no private key kept).
- **Coinjoin market** (`services/coinjoin.js`, on `@fabric/core` `types/coinjoin`, `types/coinjoinRound`, `types/coinjoinBook`, `types/bond` fidelity statics; core `docs/COINJOIN_MARKET.md`). Not JoinMarket's IRC protocol; P2TR only; refused on mainnet.
  - The Hub wallet is a **maker**: one signed `CoinjoinOffer` per pool size (`coinjoin.maker.poolSizesBtc`, or the browser pool sizes posted from `/services/coinjoin`; band tops capped at the wallet balance), fee `feeSats + floor(amount × feePpm / 1e6)`. Maker identity key `m/86'/coin'/0'/3/0` from `_rootKey`. Signed-but-never-broadcast inputs are released after `signedHoldMs`.
  - And a **taker** (`StartCoinjoin`): makers chosen from the offer book (fee- and bond-weighted random, own maker excluded); stalled makers are dropped and the round rebuilt while `minMakers` remain.
  - Wire: offers / cancels are `CONTRACT_MESSAGE` signed by the Hub key; sealed round messages are carried under a **fresh random key per message** (`_publishCoinjoinMessage`) so rounds do not point back to the Hub. Inbound via the `contract:message` handler → `coinjoin.handleContractMessage`.
  - **Fidelity bonds:** P2TR (NUMS internal key + CLTV leaf) at `m/86'/coin'/0'/2/i`, funded from the Hub wallet; a certificate signed by the bond key binds the maker key until `certExpiresAt`; offers carry the best live bond. Redeem after the lock to a new Hub wallet address.
  - Store: `stores/hub/coinjoin/` (`maker.json`, `index.json`, `rounds/`, `maker-rounds/` with round keys, `podle.json` used/blacklisted commitments, `bonds/`). Settings: `coinjoin.{enable,maker,taker,bonds,tickMs}`.
  - The pinned `@fabric/core` may lack the market: the service loads it lazily and reports `available: false` with a reason (`npm run link:fabric` for a local core).
- **Named federations** (`services/federations.js`, on core `types/federation`: descriptor, Taproot vault, withdrawal PSBT, member messages). A federation is a canonical descriptor (validators, threshold, network, publisher); its id is the descriptor hash and every member derives the same vault. Validators are cosigner keys (BIP87 `m/87'/B'/n'/0/0`), never identity keys; the Hub's is `_cosignerKey`. Members (Hubs, Passport, any Fabric key) exchange signed `CONTRACT_MESSAGE`s under the federation id: invite, response, sync, withdrawal request, signature, broadcast. Each member rebuilds a withdrawal PSBT from the request before signing. An invite to this Hub stays pending until the operator accepts.
 - **Mailbox** for members without a Fabric peer (Passport): the Hub keeps verified federation frames (its own, inbound mesh frames, posted frames; capped, deduped by frame id, persisted in `named-federations/mailbox.json`) and serves them by member pubkey. Public, rate-limited per address: **GET** `/services/federations` (network + Hub federation pubkey), **GET** `/services/federations/messages?limit=` with header `X-Fabric-Mailbox: fabric:<DELEGATION_MAILBOX_FETCH>` signed by the member key (it names the pubkey, `since`, one of the Hub's pinned origins, and purpose `federation-mailbox`; each nonce works once; a bare `?pubkey=` or a proof for another Hub or use gets 401), **POST** `/services/federations/messages { fabric }` (signed frame from a member; relayed to the mesh and acted on when this Hub is a member), **GET** `/services/federations/:federationId/vault` (confirmed coins + funding tx hex), **POST** `/services/federations/:federationId/transactions { txHex }` (sent only when it spends that vault). Frames for federations the Hub has no invite for are refused.
- **Editable documents (document contracts)** (`services/documentContracts.js` `DocumentContractsService`, on core `functions/documentRevisions`, spec core `docs/DOCUMENT_REVISIONS.md`). A held document is made editable by one `CONTRACT_PUBLISH` (`DocumentContract` genesis: name, mime, editors = signer pubkeys, threshold 1, publisher this Hub's `_fabricKey`); its id is the contract id. Each version is a `DocumentRevision` `CONTRACT_MESSAGE` signed by an editor, header `parent` = the replaced revision's frame id, body naming the version's document id (sha256 of the plaintext), its `merkleRootHex` when sealed, `revision`, `editedAt`, `note`. Making a document editable backfills its earlier `lineage` edits as revisions 1..n. Editing an older version forks (kept as a fork, never the head). Every version keeps its own document id, file, listing, and price, so old versions stay shareable and purchasable; a new version inherits the price of the one it replaces (priced versions are sealed before their revision is signed). Only this Hub's operator edits an editable document (the Hub signs). Frames live in `stores/hub/document-contracts/<contractId>.json` (+ `index.json`); revisions arriving before their publish wait in a bounded pending map; frames from non-editors are dropped. On the mesh: publishes and revisions are relayed as signed frames (`contract:publish` with a `DocumentContract` definition is not an application contract); a delivery (`_sendDocumentToPeerAddress`, not relayed) is preceded by `DocumentProvenance` `GenericMessage` envelopes carrying that version's publish + revision frames (chunked), and a buyer tags the received file with `contractId` / `revision` only when its sha256 (and sealed merkle root) match the signed revision. Inventory items and offers carry `contractId` + `revision` (`documentInventoryMarket.documentContractFields`). UI: `DocumentRevisions` on `DocumentView` (versions, forks, newer-version banner, Make editable, Edit, Download history), a version badge on `DocumentList`, the document timeline on `ContractView` (`GET /contracts/:id` adds `document`). Client: `functions/documentContractsClient` (`createDocumentContractsClient`, `versionStatus`; Bridge `documentContracts()`). Settings `documents.contracts.{path,maxFramesPerContract,maxContracts,maxPendingFrames}`. Tests: `tests/documentContracts.test.js`, `hubDocumentContracts.rpc.test.js`, `documentContractsClient.test.js`.
- **Contract and federation navigation (upstream of GoonCitizen).** Hub is the reference UI for browsing contracts, federations, and Fabric messages; applications inherit it in two layers.
  - **Framework-free view models and clients** (`functions/`, in `package.json` `exports`): `federationView` (signer, vault incl. `previous`, withdrawal rows, summary), `fabricMessageView` (log rows, filters, paging, record with parent / children / chain), `contractJournalView` (journal rows with Data + Fabric link; application timeline of log, seal, and queue rows), `collectionRecords` (`/collections/:kind/:id`, canonical page per kind, `recordLinks`), `hubContractsClient` (injectable base URL, headers, `fetch`), plus `federationVault`, `federationRegistry`, `federationContractInvite`. Browser glue: `hubContractsBrowser` (admin Bearer, else the Passport session; peer sessions go through `fetchAsPeer`).
  - **Semantic UI pages (Hub only):** `FederationPage` (`/federations/:id`: signers, vaults, withdrawals, mailbox messages, descriptor; operator actions only for the operator), `YourFederations` (member list + cosigner sign-in: `loginWithPassportAny({ request: ['cosigner'] })`), `FabricMessagesHome` (`/messages`, `activities` flag), `FabricMessageRecord` (`/messages/:id`), `CollectionRecordPage`, `ContractJournal` + the Application section on `ContractView`.
  - **Routes and access:** `GET /federations`, `/federations/:id` (id or 12-hex prefix), `/federations/:id/messages` (`since`, `limit`). The operator (admin Bearer) sees every federation; a Passport session that disclosed its `cosigner` key sees those listing it, without member URLs; any other session gets an empty list (role `signedIn`), no session 404, and detail/messages are 404 for anyone who may not see the federation (`Hub#_federationViewer`, `FederationsService#listFor` / `getFor`). `GET /messages` (`type` comma list, `contract` id prefix, `author`, `q`, `before`, `limit` ≤ 200) and `GET /messages/:id` (frame id, log id, or unique 12+ prefix; a payload `fabric:` frame is decoded; federation mailbox frames only for readers of that federation). `GET /contracts/:id` adds `application` for tracked CONTRACT_PUBLISH namespaces: `tracked`, `sidechain` head, `seals` (root-journal patches under `/namespaces/<id>`), `queue` (no frame bytes), `messages`. Page paths serve the SPA shell to `text/html`. Tests: `tests/federationView.test.js`, `fabricMessageView.test.js`, `contractJournalView.test.js`, `hubContractsClient.test.js`, `hub.federationRoutes.test.js`, `hubContractsUi.test.js`.
- **Shared from downstream (GoonCitizen):** `functions/pubkeyEmoji` (8-glyph emoji fingerprint of a Fabric key, pure-JS SHA-256) + `components/PubkeyEmoji`; `functions/documentSearch` (document type / status filters, multi-keyword search, type counts; reads Hub `isPublished` / `isLocal` / `isInventory` and app `published` / `local` / `source` rows) is the one definition of document search: `functions/documentLibraryFilter` wraps it and `DocumentList` adds a File type dropdown. `PubkeyEmoji` (`inline` for lists) shows on Security → Linked signers, `DelegationRequestsPanel`, and as a `Key emoji:` line in the native pairing / request dialog (`fabricSignApprovalDialog`). `functions/hubDelegationClient` adds `createHubDelegationClient({ baseUrl, basePath, authToken | getAuthToken, requireAuth, fetchImpl })` (+ raw `request`) for apps mounting delegation routes elsewhere; the admin-token functions wrap it. Tests: `tests/pubkeyEmoji.test.js`, `tests/documentSearch.test.js`, `tests/hubDelegationClient.test.js`.
- Added browser E2E coverage for Payjoin:
  - `scripts/verify-payjoin-e2e.js`
  - `npm run test:e2e-payjoin`
- Improved Bitcoin UI reliability:
  - service health panel in `components/BitcoinHome.js`
  - block list fallback to `/services/bitcoin` status payload when explorer path is stale
  - block generation action validation for regtest-only
- Operational decision:
  - regtest follows one autonomous path in local settings (`managed: true`, RPC `20444`)
- **Block generation and Hub wallet:**
  - The "Generate Block" button and `generateblock` RPC always use the **Hub's wallet** (`bitcoin.getUnusedAddress()`). Client-supplied addresses are ignored so that all regtest block rewards go to the Hub node.
  - **Admin token required:** The Generate Block button is hidden unless the client has the admin token (from first-time setup). `POST /services/bitcoin/blocks` and the `generateblock` RPC both require `Authorization: Bearer <admin-token>` (HTTP) or `params.adminToken` (RPC).
  - **Hub wallet spend (`sendpayment` RPC / POST `/services/bitcoin` method `sendpayment`):** requires `params.adminToken` (same token). Used for optional **Pay from Bridge** (paying from the hub bitcoind wallet). Per-identity payments use `POST /services/bitcoin/payments` instead.
  - The **Beacon** (interval block generation) uses the same Hub wallet and tracks a **core balance** (wallet balance in BTC and sats) after each epoch; this is stored in `services.bitcoin.beacon` and included in the Bitcoin status response and UI.
- **Beacon epoch chain (Fabric store):**
  - The Beacon uses the Hub's **Filesystem** to manage a Fabric store for epochs at `beacon/CHAIN`.
  - The chain is a list of **Fabric messages** of type `BEACON_EPOCH`; each message payload is the epoch object (clock, blockHash, height, balance, balanceSats, timestamp, **`contracts`** `{ clock, stateDigest }` = state root of operator-accepted tracked application contracts from `CONTRACT_PUBLISH`, optional **sidechain** `{ clock, stateDigest }`). On start the Beacon loads this chain and restores clock/state from the last message; on each epoch it appends a new message and persists via `fs.publish('beacon/CHAIN', { messages })`.
- **Tracked application contracts:** inbound `CONTRACT_PUBLISH` → pending queue (`application-contracts/STATE`); operator **Accept** via `AcceptTrackedApplicationContract` (admin token) includes the namespace in the Beacon contracts root **and** provisions a contract sidechain document at `sidechains/<contractId>/` with parent seal at `/namespaces/<contractId>` ([ADR-001](docs/ADR-001-CONTRACT_NAMESPACE_SIDECHAINS.md)). UI: Beacon Federation page. Chat ingest normalizes Hub classic (`object.content`) and application (`object.body` / channel / handle) via `functions/fabricChatNormalize.js`.
- **Sidechain global state:** logical document at `sidechain/STATE`, updated via JSON Patch (`SubmitSidechainStatePatch` / HTTP `/services/distributed/sidechain`); per-epoch full snapshots at `sidechain/SNAPSHOTS` plus append-only `sidechain/JOURNAL`; L1 reorg and startup share `resolveStateForBeaconTip` (`Chain.sidechain` on `@fabric/core/types/chain`). Manifest may include `sidechainPolicy` path rules. Application namespaces reuse the same sidechain document helpers. Beacon Federation threshold rounds: `FederationSignRequest` + `SubmitBeaconEpochSignature`.
- **BitcoinBlock (Fabric P2P + message log):**
  - On each new local chain tip (ZMQ `hashblock`), the Hub appends a `BitcoinBlock` entry to the hub message log, calls `beacon.recordEpochFromBlock` when the Beacon is running (regtest: dedupes against the same tip already recorded by the interval `createEpoch`), and gossips a signed wire `Message` of type `BitcoinBlock` to Fabric peers via `agent.relayFrom('_hub', …)`. `@fabric/core` `Peer` relays `BitcoinBlock` to other TCP peers.
  - **L1 block/tx → Fabric documents (document market):** When `bitcoin.documentBlocks` is on (default), each tip triggers `getblock` … 2 and persists a published **block summary** document (`functions/bitcoinBlockDocument.js`, MIME `application/x-fabric-bitcoin-block+json`). Optional **per-transaction** documents when `documentTransactions` / **`FABRIC_BITCOIN_DOCUMENT_TX=1`** (`functions/bitcoinTransactionDocument.js`, MIME `application/x-fabric-bitcoin-transaction+json`). Canonical JSON uses **schemaVersion 3** with **only immutable fields** (no chain-tip–mutable RPC noise; tx body is consensus **`hex`** only) so **`DocumentPublish`** / inventory HTLC preimages stay stable. Listed prices: **`documentInventoryBlockPriceSats`** / **`documentInventoryTransactionPriceSats`** (env **`FABRIC_BITCOIN_DOC_BLOCK_PRICE_SATS`**, **`FABRIC_BITCOIN_DOC_TX_PRICE_SATS`**; `≤0` omits `purchasePriceSats`). **Pruned** `bitcoind`: hub **unpublishes** and deletes local index files for heights **below `pruneheight`** (no Fabric `Tombstone`); **`bitcoinPruned`** / **`bitcoinPruneHeight`** on Bitcoin status; **`BitcoinBlock`** / Beacon remain the shared tip story. See [PAYMENTS_PROTOCOL.md](PAYMENTS_PROTOCOL.md) phase **I**, [docs/PRODUCTION_ROADMAP.md](docs/PRODUCTION_ROADMAP.md) Progress log.
  - **Block relay (P0/P1, `services/blockRelay.js`, `functions/compactBlock.js`):** per-tip arrival telemetry (local ZMQ vs each peer) at **`GET /services/market/blocks`** / `GetBlockRelayStatus`; BIP152-style compact blocks sent point to point (`GenericMessage`, core `Peer` `generic` event, never mesh-flooded), forwarded only after header PoW, rebuilt from mempool + `BlockRelayTxRequest`, then `submitblock`. `bitcoin.blockRelay` / `FABRIC_BLOCK_RELAY`; off on mainnet by default. Roadmap: [docs/BLOCK_PROPAGATION_MARKET.md](docs/BLOCK_PROPAGATION_MARKET.md).
  - **Body-hash mismatch:** If a peer sends a wire message whose body double-SHA256 does not match the header `hash` field, `Peer` **drops** the message and emits a warning (see **`fabric/docs/MESSAGE_SECURITY.md`** in the Fabric repo).
- **AMP message fields (`@fabric/core`):** `hash` = double-SHA256(body); `preimage` = single SHA256(body) for default non-sensitive messages, or zeroed when `sensitive: true`, or an explicit HTLC/custom 32-byte value — see **`fabric/docs/MESSAGE_SECURITY.md`**.

## Architecture
### Hub types (`types/`)
- **`lightningChannel.js`** — `LightningChannel` extends `@fabric/core/types/channel` with CLN identifiers (`peerId`, `shortChannelId`, `clnChannelId`, `status`) for Hub Lightning integration. Import: `@fabric/hub/types/LightningChannel`. Unit tests: `tests/fabric.lightningChannel.test.js`. Full-stack Lightning tests with `lightningd` live in the **`fabric`** repo under `tests/lightning/` (not run from hub by default).

### Core Services (`services/`)
- `hub.js`: primary service orchestrator (peer, http, bitcoin, payjoin, filesystem, chain)
- `payjoin.js`: BIP77 session/proposal service
- `coinjoin.js`: coinjoin market maker + taker on the Hub wallet, fidelity bonds
- `fabric.js`: remote Fabric synchronization wrapper
- Identity uses **secp256k1** (ECC) via `@fabric/core` Key/Identity — BIP32/BIP39, xprv/xpub. No RSA.

### UI (`components/`)
- `Bridge.js`: websocket + webrtc client bridge
- `HubInterface.js`: route shell and top-level composition
- `BitcoinHome.js`: Bitcoin dashboard — wallets, deposits under management, service health, address lookup (Payjoin deposits live on `/payments`, the faucet on `/services/bitcoin/faucet`, the explorer on `/services/bitcoin/blocks`)
- `BitcoinNodeHome.js`: `/services/bitcoin/node` — Bitcoin Core console (chain, mempool, network, deployments, peers), transaction lookup, raw broadcast
- `LightningHome.js` + `LightningNodePanel.js`: `/services/lightning` — node details, on-chain funding, payment channels and the open-channel form, BOLT11 invoices
- `BitcoinPaymentsHome.js`: payment and Payjoin proposal submission workflows
- `CoinjoinHome.js`: `/services/coinjoin` — offers, maker terms, rounds, fidelity bonds (`functions/coinjoinClient.js`; behind the `bitcoinPayments` UI flag)
- `PeerList.js`, `DocumentList.js`, `DocumentView.js`, `ActivityStream.js`: operational views

### Entry Points
- **`scripts/hub.js`** — Node.js entry; instantiates Hub with settings and starts the service.
- **`scripts/browser.js`** — Webpack entry for client bundle.
- **`scripts/build.js`** — Build script for browser assets.

### Bitcoin Networks
See [BITCOIN_NETWORKS.md](BITCOIN_NETWORKS.md) for mainnet, testnet, signet, and regtest configuration. Default RPC ports: mainnet 8332, testnet 18332, signet 38332, regtest 18443 (hub managed regtest uses 20444).

### Payment protocols (roadmap)
Fabric-native invoices and settlement are the default product shape. Future **L402**, **x402**, and **MPP** (including Tempo-style routing) are **adapter targets**, not replacements for that core model. See [PAYMENTS_PROTOCOL.md](PAYMENTS_PROTOCOL.md).

## Configuration (`settings/`)
- **`local.js`** — Runtime settings (merges `default.js`). Environment variables:
  - `FABRIC_XPRV` — preferred operator extended private key (same identity across the Fabric suite).
  - `FABRIC_SEED` / `FABRIC_MNEMONIC` — BIP39 alternative (or an `xprv…` string in `FABRIC_SEED`).
  - `FABRIC_PORT` — P2P listen port (default 7777).
  - `FABRIC_INTERFACE` / `FABRIC_PEER_INTERFACE` — **Peer** bind address (default `0.0.0.0`). For the dedicated `relay.goon.vc` NIC use `65.21.231.149` (see `deploy/env.relay.goon.vc.example`).
  - `FABRIC_PUBLIC_HOST` / `FABRIC_ADVERTISE_HOST` — hostname for peering offers / self-dial filter (use `relay.goon.vc`).
  - `FABRIC_HUB_PORT` / `PORT` — HTTP listen port (default 8080).
  - `FABRIC_HUB_HOSTNAME` / `HOSTNAME` — HTTP hostname.
  - `FABRIC_HUB_INTERFACE` / `INTERFACE` / `FABRIC_HTTP_INTERFACE` — **HTTP** bind interface (default `0.0.0.0`). Behind Caddy use `127.0.0.1`; bare public HTTP may use `65.21.231.149`.
  - `FABRIC_HUB_ALLOWED_HOSTS` — Comma list of extra `Host` names that count as loopback (besides IP literals, `localhost`, and `FABRIC_HUB_HOSTNAME`). A loopback socket with any other Host gets **421** (DNS-rebinding guard); proxied requests (forward headers) are never loopback-trusted.
 - `FABRIC_HUB_PUBLIC_ORIGIN` — the Hub's public origin (payjoin `pj=`, Passport sign-in). `FABRIC_HUB_PASSPORT_ORIGINS` — comma list of further public origins Passport sign-in is issued for (e.g. `https://hub.goon.vc`).
 - `FABRIC_HUB_WS_ORIGINS` — comma list of extra browser origins allowed to open the Hub WebSocket over loopback (besides the Hub's own, Passport extension origins, and non-browser clients).
 - `FABRIC_HUB_CSP` — `0` drops the Content-Security-Policy header (default on; `'unsafe-inline'` scripts only with `FABRIC_DEV_PUSH_BROWSER_IDENTITY`).
 - `FABRIC_HUB_DEBUG` — Set to `true` or `1` for verbose hub logging (`settings.debug`).
  - `FABRIC_EXPLORER_URL` — Optional HTTP **origin** for `@fabric/core` Bitcoin explorer fallback (e.g. `http://127.0.0.1:8080` when this Hub serves `/services/bitcoin`). Omit for RPC-only block/tx in core; address-index helpers require an explorer.
- **Regtest LAN / playnet chain sync:** automatic **`addnode`** targets merge `settings.bitcoin.p2pAddNodes`, **`FABRIC_BITCOIN_P2P_ADDNODES`**, and (for **regtest** only) default **`hub.fabric.pub:18444`** unless **`FABRIC_BITCOIN_SKIP_PLAYNET_PEER=1`** (override with **`FABRIC_BITCOIN_PLAYNET_PEER`**). Implemented in `@fabric/core` `Bitcoin` after RPC ready; signet/testnet use the same list shape; **mainnet** skips public peers unless `p2pAddNodesAllowMainnet`. Manual: `npm run bitcoin:addnode` (see [BITCOIN_NETWORKS.md](BITCOIN_NETWORKS.md)). Browser `bitcoinClient` uses the local Hub `/services/bitcoin` only.
- **Sidechain signals (playnet):** optional per-block scan via **`FABRIC_SIDECHAIN_SCAN=1`** / `bitcoin.sidechainScan` — OP_RETURN magic + watched addresses; Activity `SidechainScan`. Timelock maturation (e.g. +100 blocks) is policy on top of height + `locktime` hints (`functions/sidechainBlockScan.js`).
- **Fabric hallmarks (opt-in, on-chain only):** **`FABRIC_HALLMARKS=1`** / `bitcoin.hallmarks.enable` publishes a 40-byte OP_RETURN on each new tip (regtest): `c0d3f33d` + last 4 bytes of tip hash + SHA-256 commitment over tip + Hub contract id + latest sidechain/contracts digests. **`FABRIC_HALLMARKS_SCAN=1`** / `hallmarks.scan` decodes hallmarks in tip scan (Activity `FabricHallmark`). Never gossiped on Fabric P2P. Admin RPC: `PublishFabricHallmark`.
- **L1 → document index:** **`FABRIC_BITCOIN_DOCUMENT_BLOCKS=0`** disables block documents; **`FABRIC_BITCOIN_DOCUMENT_TX=1`** enables per-tx documents; **`FABRIC_BITCOIN_DOC_BLOCK_PRICE_SATS`** / **`FABRIC_BITCOIN_DOC_TX_PRICE_SATS`** set default list prices (`0` = omit `purchasePriceSats`).
- **Full raw blocks as documents (opt-in, off by default):** **`FABRIC_BITCOIN_DOCUMENT_RAW_BLOCKS=1`** / `bitcoin.documentRawBlocks` stores each ZMQ `rawblock` (consensus bytes, MIME `application/x-bitcoin-block`) as a published, purchasable Document, split into 32 KiB blobs on delivery (`_ensureBitcoinRawBlockDocument`). It keeps a second copy of every block beside bitcoind's — hundreds of GB on mainnet — so leave it off unless the host means to sell block data. Price **`FABRIC_BITCOIN_DOC_RAW_BLOCK_PRICE_SATS`** (default 10000); cap **`FABRIC_BITCOIN_DOCUMENT_RAW_BLOCKS_MAX_BYTES`**; pruned with the other Bitcoin documents below `pruneheight`.
- **Federation vault internal key:** **`FABRIC_FEDERATION_INTERNAL_KEY_MODE`** / `settings.federation.internalKeyMode` — default **`nums`** (keep historical NUMS UTXOs). Core n≥2 ladder default is MuSig2 (new address). Do not switch to `musig2` until those coins are swept. Beacon genesis omits the field; Hub overlays at Accept so vault ≡ Beacon `spendAddress`.
- **Federation witness scheme:** Federations checkbox / `SetDistributedFederationPolicy` `signatureScheme`. **`schnorr`** (default, BIP340) or **`bls`** (BLS12-381 bundles from `@fabric/core` `functions/bls`, bound to the same secp256k1 validators). When **`FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS`** is set, **`FABRIC_DISTRIBUTED_FEDERATION_SIGNATURE_SCHEME`** selects the scheme. Vault spending stays Schnorr / Taproot.
- **Payjoin:** **`FABRIC_PAYJOIN_INTERNAL=1`** turns on internal Payjoin (off by default); **`FABRIC_PAYJOIN_SEND_TIMEOUT_MS`** (30000), **`FABRIC_PAYJOIN_MAX_FEE_CONTRIBUTION_SATS`** (1000). See [docs/PAYJOIN.md](docs/PAYJOIN.md).
- **Tor onion service (off by default):** `settings.tor` (`functions/hubTor.js`, `services/tor.js` `HubTor`), turned on by onboarding's Tor checkbox, `hub setup --tor`, `hub tor enable`, or env. Setup keys in STATE: `TOR_ENABLE`, `TOR_MODE`, `TOR_CONTROL_PORT`, `TOR_ADVERTISE` (a `PUT /settings/TOR_*` restarts it live). Env wins: **`FABRIC_TOR=1`**, **`FABRIC_TOR_MODE`** (`managed` | `control`), **`FABRIC_TOR_BIN`**, **`FABRIC_TOR_CONTROL_PORT`** (`[host:]port`, default 9051), **`FABRIC_TOR_CONTROL_PASSWORD`**, **`FABRIC_TOR_PEER=0`** (HTTP only), **`FABRIC_TOR_ADVERTISE=1`**. One v3 key per Hub, kept as a Tor `HiddenServiceDir` at `<store>/tor/hidden_service` (0700/0600; `functions/torOnionKey.js`), so the address survives restarts and mode changes. **Managed** runs a private `tor` (`<store>/tor/torrc`, rewritten each start; no SOCKS or control port; `__OwningControllerProcess` ends it with the Hub; restarts with backoff). **Control** asks an existing Tor (same host: the target is 127.0.0.1) with `ADD_ONION … Flags=DiscardPK` (NULL / HASHEDPASSWORD / COOKIE auth) and `DEL_ONION` on stop. Onion port 80 reaches a Tor-only 127.0.0.1 listener whose sockets are handed to the Hub's HTTP server with no remote address and `socket.fabricTransport = 'tor'`, so onion visitors never get loopback trust (they share one rate-limit bucket); the Fabric Peer port is published too unless `peer` is off. No outbound `.onion` dialing / SOCKS. `GET /services/tor` gives an admin the full status; others see the address only with `advertise` on and the service running. A running onion origin is pinned for Passport sign-in at start. Tests: `tests/hubTor.test.js`.
- **Document Market (opt-in):** **`FABRIC_DOCUMENT_MARKET_ACCUMULATE=1`** persists peer `INVENTORY_RESPONSE` rows in `collections.documentoffers`. **`FABRIC_DOCUMENT_MARKET_REPUBLISH=1`** (implies accumulate) republishes **held** files at `markupBps` (default 1000 = 10%) + `markupSats`. Env: **`FABRIC_DOCUMENT_MARKET_MARKUP_BPS`**, **`FABRIC_DOCUMENT_MARKET_MARKUP_SATS`**, **`FABRIC_DOCUMENT_MARKET_MIN_PRICE_SATS`**. Settings: `documents.market`. Helper: [`functions/documentInventoryMarket.js`](functions/documentInventoryMarket.js) (`@fabric/hub/functions/documentInventoryMarket`). Offers are one State shared with applications: the map at Fabric path `/collections/documentoffers` (`STATE_PATH`, `offerStatePath`; `replacePeerOffers(…, { patch })` collects RFC 6902 ops), served as **GET** `/offers` (`?documentId=`) and **GET** `/documents/:id/offers` (public view, same result as `ListDocumentOffers`); plan for GoonCitizen: [docs/DOCUMENT_OFFERS_CONSOLIDATION.md](docs/DOCUMENT_OFFERS_CONSOLIDATION.md). Outbound inventory still lists only local blobs. **Free documents** are fetched through the same document exchange: a published free document is listed at rate 0 (`_syncDocumentExchangeListings`; `documents.freeExchange.{enable,maxBytes,maxListings}`, defaults on / 8 MiB / 256, since each listing keeps a sealed copy in memory). PeerView shows **Get** for a free listing (want `maxSats: 0`, pinned to that peer; core treats a zero cap as free only) and **Buy** for a priced one.

### Storage
- **`stores/hub/`** — Filesystem-based state persistence (LevelDB for peers, JSON for documents and `STATE`).
- **`stores/hub/STATE`** → **`.settings`** — First-time setup (`NODE_NAME`, `IS_CONFIGURED`, Bitcoin knobs). Wiping this directory restarts onboarding. **`npm run reset:stores`** removes CLI `stores/hub`, desktop `~/Library/Application Support/Fabric Hub/stores/hub`, the legacy Electron profile copy, and (unless `--setup-only`) Bitcoin/Lightning datadirs + logs. Quit Hub first. Bitcoin/Lightning chain data is **not** inside `stores/hub` itself (`stores/bitcoin-*`, `stores/lightning/`).
- Admin token is **client-only** (never stored on server); verified by Schnorr signature against the Hub identity key (`_fabricKey`).
- **`stores/hub/ROOT_KEY`** — the root key when no operator key is configured (`functions/hubRootKey.js`, loaded by `scripts/hub.js`): generated once, sealed with Electron `safeStorage` by the desktop shell (handed to the Hub over the parent port), else a 0600 file. Never replaced when unreadable; wiping `stores/hub` makes a new identity.
- **Server keys** (`functions/hubAccount.js` `hubServerKeys`): `_rootKey` is the master and only derives. Account 0 on the Hub's network gives `_fabricKey` (identity `m/44'/F'/0'/0/0`: Fabric messages, the Peer, admin tokens, the local signer) and `_cosignerKey` (BIP87 `m/87'/B'/0'/0/0`: the federation and Beacon validator). Coinjoin and bond keys keep their `m/86'` paths. Nothing signs with `_rootKey` itself.
- **`assets/`** — Static web assets served by HTTP server.

## First-Time Setup
On first run (no `stores/hub/STATE` with `settings.IS_CONFIGURED`), Hub defers managed bitcoind and the UI shows a staged Onboarding modal:
1. **Welcome** — what Hub is, admin token is browser-only, how to reset (`npm run reset:stores`; tray **Reveal Hub data folder**).
2. **Node** — name, optional LAN HTTP (`HTTP_SHARED_MODE`), document disk / cost-per-byte.
3. **Bitcoin** — beginner knobs aligned with Jameson Lopp’s [Bitcoin Core Config Generator](https://jlopp.github.io/bitcoin-core-config-generator/) (preset, network, managed vs remote RPC, listen, prune vs txindex, dbcache, maxconnections, maxuploadtarget, optional Lightning). The Bitcoin step shows **one accordion group at a time**. Managed bitcoind defaults to **no transaction relay** (`-blocksonly=1` plus `-walletbroadcast=1`, so Hub wallet sends still go out; Core 29 has no `-txrelay` flag). Completing setup downloads pinned **Bitcoin Core 29.4** and (when requested) **Core Lightning** into `binaries/<platform>-<arch>/`.
4. On process start, before setup is saved, Hub signs the admin token (Fabric Token, capability OP_IDENTITY) and writes it to `<userData>/hub-admin-token` (mode 0600). The desktop shell copies that token into OS secure storage. `FABRIC_HUB_DEFER_SETUP=1` skips this and leaves minting to the setup request. Completing setup reuses that token, seeds Hub `STATE` collections + `peers/`, and shows a spinner for **at least 2.5s** while `GET /settings` reports `configured`.
5. The token is not stored in `STATE`. The next process boot reads `stores/hub/STATE` `.settings` and signs a new startup token only while the Hub is still unconfigured.
6. Admin token authenticates `PUT /settings/:name` (Bearer header).
7. Token is stored in client `localStorage`; client refreshes via `POST /settings/refresh` before expiry (1-year lifetime).

**Settings API** (base path `/settings`): Serves `applicationString` (HTML) when `Accept: text/html`, JSON when `Accept: application/json`.
- `GET /settings` — List all settings; includes `{ configured, needsSetup }` for first-time setup status.
- `POST /settings` — Bootstrap when not configured: creates signed admin token (client-only) and initial config; returns `{ token, configured, expiresAt }`. Returns 403 when already configured.
- `GET /services/binaries` — Bitcoin Core / Core Lightning install status for this platform (`binaries/`).
- `POST /services/binaries` — Download and extract pinned binaries (allowed during first-time setup, or with admin token). Body `{ bitcoin, lightning, setupUiSecret? }`.
- `POST /services/binaries/check` — Fetch bitcoincore.org + GitHub latest, compare to Hub pins and local `bitcoind`/`lightningd`; download the pin only if missing. Does not install a newer remote release.
- `POST /settings/refresh` — Refresh admin token (requires current token in `Authorization: Bearer` or body `{ token }`); returns `{ token, expiresAt }`.
- `GET /settings/:name` — Get a specific setting.
- `PUT /settings/:name` — Update a specific setting (requires `Authorization: Bearer <admin-token>`).

## RPC Methods (via WebSocket)
The Hub registers these methods on `this.http._registerMethod(...)`:

| Method | Purpose |
|--------|---------|
| `GetNetworkStatus` | Returns clock, peers, documents, contract ID, network address, setup status |
| `GetSetupStatus` | Returns { configured, needsSetup } for first-time setup |
| `ListPeers` | Alias for GetNetworkStatus (peer list focus) |
| `AddPeer` | Connect to a Fabric peer by address |
| `RemovePeer` | Disconnect from a peer |
| `GetPeer` | Get detailed info for a peer |
| `SetPeerNickname` | Set local nickname for a peer |
| `SendPeerMessage` | Send chat message to a specific peer |
| `SendOnion` | Source-route via nested `P2P_FORWARD` — params `{ path: [pubkeyHex…], text?, encrypt? }` or `{ path, messageBase64 }`; text defaults to tip-sealed (`onionChatSeal`); `encrypt: false` for plaintext; first hop must be connected; TCP only |
| `SendPeerFile` | Send a document to a specific peer |
| `ListDocumentExchanges` | **Admin only** — `{ adminToken }` → open document exchanges (Peer) and this Hub's exchange HTLC claims (no secrets or tx hex) |
| `SubmitChatMessage` | Broadcast chat to all peers and WebSocket clients (Hub `content` or application `body` / channel / handle) |
| `ListCoinjoinOffers` | Coinjoin offer book (`{ amountSats?, makerPubkey? }`) with fee for the amount and bond value, plus the Hub's own offers |
| `CreateCoinjoinOffer` | **Admin** — maker terms `{ enable, poolSizesBtc, feeSats, feePpm, txFeeContributionSats }`; re-signs the Hub's offers |
| `StartCoinjoin` | **Admin** — `{ amountSats, makers?, feeRateSatVb?, maxFeeSats?, requireBond? }` → taker round from the Hub wallet |
| `GetCoinjoinRound` | **Admin** — `{ roundId }` (taker round id or maker fill id) → round without keys; no id lists every round |
| `CreateFidelityBond` | **Admin** — `{ amountSats, locktime, certBlocks? }` → fund a bond from the Hub wallet and certify the maker key |
| `ListFidelityBonds` | **Admin** — bonds with status, value, lock, certificate expiry; allowed locktimes |
| `RenewBondCertificate` | **Admin** — `{ id, certBlocks? }` |
| `RedeemFidelityBond` | **Admin** — `{ id, destinationAddress?, feeSats? }` after the lock height |
| `ListTrackedApplicationContracts` | Pending + accepted CONTRACT_PUBLISH namespaces and contracts `stateRoot` |
| `AcceptTrackedApplicationContract` | **Admin** — `{ contractId, adminToken }` → accept into Beacon-tracked set |
| `RejectTrackedApplicationContract` | **Admin** — `{ contractId, adminToken }` → drop pending or untrack accepted |
| `EmitTombstone` | **Admin only** — `{ messageId?, documentId?, adminToken }` (at least one of `messageId`, `documentId`) — appends Fabric message `Tombstone` to the hub log (`_appendFabricMessage`), updates `STATE`, may JSON Patch `remove` an activity row, may **unpublish** a document id from `collections.documents`; broadcasts `GenericMessage` `{ type: 'Tombstone', object: { activityMessageId, documentId } }` so Bridge fires `fabric:tombstone` |
| `CreateDocument` | Store a document (base64 content) |
| `ListDocuments` | List document metadata (when Document Market accumulate is on, includes remote offer rows + `documentMarket`) |
| `ListDocumentOffers` | Peer inventory book (`collections.documentoffers`); optional `{ documentId }` |
| `RefreshDocumentMarket` | Query connected peers for document inventories (no-op unless accumulate is on) |
| `GetDocument` | Retrieve document with content |
| `PublishDocument` | Add document to global state |
| `EditDocument` | `{ id, content \| contentBase64, name?, mime?, note?, purchasePriceSats?, adminToken? }` — new version beside the old one; for an editable document (admin) also signs its `DocumentRevision`; result adds `contractId`, `contractRevision`, `fork` |
| `ListDocumentRevisions` | `{ id }` — the document's contract history (`revisions`, `forks`, `head`), or its old `lineage` with `contractId: null` |
| `CreateDocumentContract` | **Admin** — `{ id, editors?, note? }` → make a held document editable (publish + backfilled revisions) |
| `GetDocumentContract` | `{ contractId }` or `{ id }`, `includeFrames?` → contract, revisions annotated with `held` / `published` / price / offers |
| `GetDocumentProvenance` | `{ id }` → one version's publish + revision frames as a `FabricMessageCollection` (`verifyDocumentProvenance` offline) |
| `SubmitDocumentRevisionFrame` | `{ fabric }` — a signed revision from another editor (a publish frame needs `adminToken`); accepted frames are relayed |
| `VerifyBitcoinL1Payment` | Params `{ txid, address, amountSats }` — confirms L1 pays invoice address (via Hub `bitcoind`) |
| `RegisterWebRTCPeer` | Register browser WebRTC peer id (Hub signaling; not PeerJS) |
| `ListWebRTCPeers` | List available WebRTC peers for mesh; each entry includes `lastSeen` / `registeredAt` (plus `connectedAt`) so browsers can match hub ordering after heartbeats; cross-cluster ids also arrive via `P2P_PEER_GOSSIP` on WebRTC data channels (`RelayFromWebRTC` / Fabric P2P relays the same type) |
| `SendWebRTCSignal` | Relay WebRTC signaling (offer/answer/ICE) between browser clients |
| `RelayFromWebRTC` | Relay messages received via WebRTC data channel to all WebSocket clients and Fabric P2P peers |
| `CreateExecutionContract` | Params `{ name?, program: { steps: [...] } }` — runs the sandboxed Fabric opcode machine, persists `ExecutionContract` |
| `RunExecutionContract` | Params `{ contractId }` — re-runs the stored program; returns `RunExecutionContractResult` (trace/stack, `runCommitmentHex` SHA-256 of canonical run, no contract mutation) |
| `GetSidechainState` | Returns `{ version, clock, stateDigest, content, policy }` for logical sidechain document (`sidechain/STATE`) |
| `GetSidechainJournal` | Params `{ limit?, includePatches? }` — append-only patch journal summary |
| `GetSidechainSnapshots` | Params `{ limit?, includeContent? }` — sealed snapshot index by beacon clock |
| `SubmitSidechainStatePatch` | Params `{ patches, basisClock, federationWitness? }` — RFC6902 ops on `content`; `adminToken` when no federation validators configured |
| `GetContractSidechainState` | Params `{ contractId }` — contract sidechain document for an **accepted** CONTRACT_PUBLISH namespace (`sidechains/<id>/`; ADR-001) |
| `SubmitContractSidechainStatePatch` | Params `{ contractId, patches, basisClock?, federationWitness?, adminToken? }` — patch contract sidechain + seal head at Hub `/namespaces/<id>` |
| `ListPendingBeaconEpochSignatures` | Pending Beacon Federation epoch sign rounds (threshold not yet met) |
| `SubmitBeaconEpochSignature` | Params `{ commitmentDigest, pubkey, signature }` — BIP340 over `signingStringForBeaconEpoch` |
| `AnchorExecutionRunCommitment` | Params `{ commitmentHex, adminToken }` — **regtest + named wallet only**: broadcasts OP_RETURN of the 32-byte digest; returns `AnchorExecutionRunCommitmentResult` with `txid` |
| `PublishFabricHallmark` | Params `{ adminToken, tipBlockHash? }` — **regtest + named wallet only**: OP_RETURN 40-byte Fabric hallmark (tip + Hub contract + latest sidechain/contracts digests); on-chain only |
## Message Types (P2P & WebSocket)
- `P2P_CHAT_MESSAGE` — Chat over Fabric P2P
- `P2P_FILE_SEND` — File transfer over P2P
- `ChatMessage` — WebSocket broadcast of chat
- `P2P_CHAT_MESSAGE` — Chat over WebRTC mesh (matches Fabric P2P pattern); when received, Bridge wraps in `P2P_RELAY` envelope and relays via `RelayFromWebRTC` to hub
- `P2P_RELAY` — Mesh **flood** envelope (raw inner Message bytes on Peer mesh; JSON hops layout on Hub↔browser WS). Not for IP-hiding routes.
- `P2P_FORWARD` — Directed onion hop (`nextPeer` + `ttl` + nested inner). TCP Peer peels/forwards via `@fabric/core`; Hub exposes **`SendOnion`**. Do not WS-flood outer frames (Bridge drops). See core `docs/P2P_FORWARD.md`.
- `FileMessage` — WebSocket broadcast of received files
- `JSONCall` / `JSONCallResult` — RPC request/response

### Hub ↔ browser (Fabric frames)
- **SPA refresh:** `spaFallback` (default on) + **`res.format`** on **`GET /settings`** / **`GET /settings/:name`** (HTML vs JSON). In-app: **`/settings`**, **`/settings/security`**; **`/sessions`** and **`/security`** redirect to **`/settings/security`**; **`/sessions/:id`** is session detail (same path as REST `GET /sessions/:id` when not HTML). **`/services/bitcoin/…`** etc. rely on the same pattern so refresh returns the shell. Hub UI routes prefer **plural** resource paths (**`/activities`**, **`/peers`**, **`/documents`**, **`/contracts`**, **`/sidechains`**); **`/activity`** → **`/activities`**, **`/home`** → **`/`**, and legacy singular **`/document/…`** / **`/peer/…`** redirect to **`/documents/…`** / **`/peers/…`**. **`/downloads`** is the FileBrowser (`assets/downloads/index.json`); paths **with a file extension** (`/downloads/index.json`, `/downloads/mac/Hub.dmg`) are static files. Short bookmarks (**`/payments`**, **`/invoices`**, **`/resources`**, **`/bitcoin`**, **`/wallet`**, **`/tx/:txid`**, **`/block/:hash`**) **redirect** to the canonical **`/services/bitcoin/…`** paths. Unknown paths show an in-app **not found** segment instead of a blank shell.
- WebSocket carries **binary** `Message` buffers (see `@fabric/http` `HTTPServer`). Bridge parses with `Message.fromBuffer`; JSON-RPC uses outer type `JSONCall`. The same RPC surface is available over **HTTP** as JSON-RPC 2.0 **`POST /services/rpc`** only (enabled on the Hub via `jsonRpc` in the `HTTPServer` constructor; implemented in `@fabric/http`).
- **L1 invoice verify (HTTP):** `GET /services/bitcoin/transactions/:txid?address=&amountSats=` — same resource as the raw transaction; with both query params the response is the payment proof (`verified`, `confirmations`, `inMempool`, `matchedSats`). Alternate: JSON-RPC `verifyl1payment` on `POST /services/bitcoin`. Client: [`functions/bitcoinClient.js`](functions/bitcoinClient.js) `verifyL1Payment`. UI: `/services/bitcoin/resources`.
- **Standard types** — Cohesive outer-type list, opcodes, and inner types pending promotion: [`functions/fabricMessageRegistry.js`](functions/fabricMessageRegistry.js); **`GenericMessage` is transitional** (see [MESSAGE_TRANSPORT.md](MESSAGE_TRANSPORT.md)). Core AMP bodies are typed fields (`@fabric/core` `docs/MESSAGE_BODY.md`); HTTP maps JSON. Application GroupOffer / federation invites may also arrive as opaque `fabric:<hex>` `CONTRACT_MESSAGE`s.
- **FabricBridgeEnvelope** — Optional `GenericMessage` JSON body with `@fabric/BridgeEnvelope`, `v`, `fabricType`, `payload` ([MESSAGE_TRANSPORT.md](MESSAGE_TRANSPORT.md), [`functions/fabricBridgeEnvelope.js`](functions/fabricBridgeEnvelope.js)). Bridge dispatches `fabricBridgeEnvelope` window event when present.
- **Activity tombstone** — Hub appends a `Tombstone` entry via `_appendFabricMessage` (sequential `messages/*.json` + chain hooks) and broadcasts `GenericMessage` JSON `{ type: 'Tombstone', object: { activityMessageId, documentId } }`. Bridge dispatches `fabric:tombstone` on `window` with that detail (and may also apply JSON Patch `remove` for `/messages/<id>` when an activity row is removed). Unpublishing uses optional `documentId` on `EmitTombstone` to drop the doc from the hub published catalog (file remains under `documents/<id>.json`).
- **WebRTC** — Data channel `binaryType` is `arraybuffer`; binary frames are parsed like the WebSocket path. `sendToWebRTCPeer` accepts `Message` / `Buffer` / `ArrayBuffer` or legacy JSON objects. Before anything else on a channel counts, both ends run the core channel-bound session handshake (`@fabric/core/functions/channelSession`: signed `P2P_SESSION_OFFER` / `P2P_SESSION_OPEN` bound to the connection's DTLS fingerprints) through `functions/webrtcSessionGate.js`; the peer is `webrtcPeers[id].publicKey` from then on (status `handshaking` until then). Each tab signs with its own random session key (`sessionStorage` `fabric:webrtc:sessionKey`), not the user's identity.
- **WebSocket auth (optional)** — `settings.websocket`: `requireClientToken`, `clientToken`; env `FABRIC_WS_REQUIRE_TOKEN=1`, `FABRIC_WS_CLIENT_TOKEN`. Browser: `window.FABRIC_WS_CLIENT_TOKEN` so the Bridge appends `?token=` to the WS URL.

## Development
### Chromium extension (same UI as the site)
- **`npm run build:extension`** — produces `extension/popup.bundle.js` and copies Semantic + jQuery into `extension/vendor/`. Load **unpacked** from the `extension/` directory. Identity storage matches the web app (`localStorage` / `sessionStorage`); see **[EXTENSION.md](EXTENSION.md)**.

### Desktop (Electron)
- **`npm run desktop`** — builds browser assets and launches Electron; `scripts/desktop.js` runs the Hub as an Electron `utilityProcess` (restarted after crashes; graceful stop on quit; packaged fuses turn RunAsNode off), sets **`FABRIC_HUB_APP_ROOT`** (packaged: `app.getAppPath()`; dev: repo root — `app.getAppPath()` would wrongly be `scripts/`) and **`FABRIC_HUB_USER_DATA`** (writable `stores/`, Bitcoin datadir, etc.). HTTP bind: **loopback by default** when `HTTP_SHARED_MODE` is unset; **Admin → HTTP shared mode** persists `HTTP_SHARED_MODE` so the hub binds `0.0.0.0` for LAN access (same as CLI; no `FABRIC_HUB_INTERFACE` override from Electron). The shell still loads the UI at `127.0.0.1`. Window / installer icons are the suite lettermark (`build/icon.{icns,ico,png}`); browser tabs use `assets/favicon.*`. Canonical generator: `@fabric/http` `npm run make:icons`. Packaged builds expose a **tray** with **Run at startup** (OS login item / Linux XDG autostart; `--hidden` so Bitcoin + Fabric + Lightning stay up), Hub status, and native notifications for Passport sign requests and `fabric:` messages. The window shows only the Hub origin, IPC answers only that origin, permissions are default-deny, the admin token is kept with `safeStorage`, and logs go to `<userData>/logs/fabric-hub.log` (secrets scrubbed). Shell rules live in `functions/desktopShellPolicy.js`; it and the scrubbed log (`functions/desktopLogFile.js`) are exported for applications' desktop shells (Sensemaker). See **[docs/DESKTOP.md](docs/DESKTOP.md)** (Security & privacy).
- **`fabric:` protocol** — Opaque **`fabric:<frame>`** (a whole wire **`Message`**, base64url or hex), checked by core `decodeFabricUri` in `decodeOpaqueFabricUri` (body hash, known type, BIP340 author when signed). **`FabricMessagePrompt`** only views such frames, showing **Signed by** the author or **Not signed**; it signs nothing. Legacy **`fabric://message?…`**; envelope JSON **`docs/FABRIC_MESSAGE_ENVELOPE.md`**. There is no `fabric://login` and no delegation signing: an execution contract's `DelegationSignRequest` step is signed only by a full key held in the browser. **`functions/fabricProtocolUrl.js`**, **`functions/fabricMessageEnvelope.js`**, **`scripts/desktop.js`**.
- **Passport sign-in (v2)** — spec: `@fabric/core` `docs/PASSPORT.md`. The Hub mounts `@fabric/http` `passportHttp` (`functions/hubPassport.js`): `POST /sessions/challenges`, `POST /sessions { assertion }`, `GET|DELETE /sessions/current`, and under the desktop shell only `POST /sessions/self` (the Hub signs its own operator in with its identity key; direct loopback, own loopback `Origin`). Origins are pinned: loopback on the Hub port, `FABRIC_HUB_PUBLIC_ORIGIN`, `payjoin.publicOrigin`, each origin in `FABRIC_HUB_PASSPORT_ORIGINS` (comma list; `https://hub.goon.vc` on the shared host), and each `FABRIC_HUB_ALLOWED_HOSTS` name on the Hub port; `Host` never adds one. A Passport or page from before v2 gets 426 `passport_outdated` ("update Passport"); a page marked by an older Passport says so instead of offering sign-in. Cutover from v1: [docs/PASSPORT_V2_CUTOVER.md](docs/PASSPORT_V2_CUTOVER.md) (`npm run cutover:vaults` lists every vault whose keys change and exits 1 while any holds coins). The page (`functions/passportSiteLogin.js`, `IdentityManager#handleLoginWithPassport`) fetches a challenge, hands it to Passport over a transferred `MessagePort` (`@fabric/http` `passportPage`), posts the assertion back, and reads `GET /sessions/current`. The session is the HttpOnly `fabric.session` cookie; the page keeps only the public view in memory (`functions/passportSession.js`) and stores no token. The watch-only identity comes from the session; its balance comes only from a shared `wallet` disclosure (**Show my wallet** signs in again requesting `wallet`), never from the identity. Passport is detected by `probePassport` (`PASSPORT_HELLO` answered on a transferred port; an older Passport's `<html>` marker reads as outdated). Hub actions that need a signature still need a full key in the browser.
- **Passport peer sessions (v3)** — spec: `@fabric/core` `docs/PASSPORT.md` "Peer sessions". No origin is pinned: the user signs in to the Hub *by its identity key* (`hubAccount` identity, the same key `selfSign` uses). `mountHubPassportPeer` (`functions/hubPassport.js`) attaches `@fabric/http` `passportPeer` (transport doc: `@fabric/http` `docs/PASSPORT_PEER.md`): on the Hub WebSocket, calls signed by the session key reach `withContext` methods (`GetPassportSession` answers who); over HTTP, `GET /sessions/peer` (`{ peer, network }`), `POST /sessions/peer` (handshake), and any request with an `X-Fabric-Request` signed by the session key gets `req.passportSession`. Routes read either kind of session with **`hubRequestSession(hub, req)`** (peer or v2 cookie/Bearer, one shape; the watchtower uses it). This is the **reference integration**: apps built on the Hub (Sensemaker, GoonCitizen) call `@fabric/hub/functions/hubPassport` instead of mounting their own; `opts.onSession` maps a sign-in to an app user. The pinned origins above become the Hub's signed `homes` (they only soften Passport's "new site" warning). A Passport whose hello answers `peer: 3` (`probePassportPeer`) gets the peer path from `IdentityManager`: `loginWithPassportPeer` asks Passport to connect to this origin's Hub WebSocket (or given endpoints), Passport checks the Hub key, prompts, and keeps the session and its session key; the page keeps only the view (`peerSessionId`, no cookie) and calls through Passport (`callPeer`). An older Passport falls back to v2. Over loopback, Chrome Passport still needs its id in `FABRIC_PASSPORT_EXTENSION_IDS` to open the socket.
- **Browser identity** (`functions/hubAccountVault.js`) — the only local record is a core `FabricAccountVault`: the master xprv sealed by the lock password, the current account + network, and public data per pair. New identities ask for the optional BIP39 passphrase and a separate lock password. The account switcher (`FabricIdentityAccountControls`) picks account and network after unlock; the wallet watches `m/84'/B'/n'` and `m/44'/B'/n'` and hands out addresses from 84' only. Backups hold the sealed master only; there is no mnemonic in backups and no plaintext sessionStorage copy. A master xprv/tprv (depth 0) from elsewhere can be sealed in place of a phrase (IdentityManager **Use a master private key**, `parseMasterKeyInput`). **Identity Home** (`/settings/identity`, `components/IdentityHome.js`, view model `functions/identityHomeView.js`): master fingerprint + root xpub (hidden by default), every cached account with identity / cosigner / wallet keys and paths, account labels (vault public cache) and notes, site links (origin or `fabric-peer:<pubkey>` → `main` / `pairwise` / `manual` key; pairwise follows Passport `siteIdentity.ts` `m/7777'/F'/n'/0/<sha256("fabric-passport:pairwise:1\n"+scope)>`), and a pubkey lookup. Notes live unsealed in `fabric.identity.notes` (public keys + user text only), cleared on forget/replace. Tests: `tests/identityHomeView.test.js`, `tests/identityHome.ui.test.js`.
- **Delegation (linked signers)** — the Hub is a delegation participant (`@fabric/core` `types/delegation`, `docs/DELEGATION.md`; `services/delegation.js` `HubDelegation`, mounted by `functions/fabricDelegateHub.js`, state in `stores/hub/delegation/`). Passport pairs with it (`DELEGATION_LINK_OFFER` … six-digit code in a **native** dialog, `functions/fabricSignApprovalDialog.js`) and grants flow both ways (the Hub's covers `identity`, `passport`, `federation` and discloses `_cosignerKey`). `DELEGATION_REQUEST`s (loopback from a Passport `Origin` — Chrome ids from `FABRIC_PASSPORT_EXTENSION_IDS` / `settings.passport.extensionIds`, or any `moz-extension://` — or via the public mailbox) are decided by **signing rules** (`functions/signerRules.js` pure, `services/signerRules.js` → `stores/hub/signer-rules.json`; fail closed, decline wins, withdrawals need `maxAmountSats` ≤ `maxWithdrawalSats`) or wait for the operator (desktop dialog; web: Notifications, admin routes `/services/delegation/requests[/:hash/sign|decline]`, `/rules`, `/decisions`, `/signers`, `/grants/:hash/revoke`). Federation requests are answered by `FederationsService#answerDelegated` as the cosigner; mesh federation events go through the same rules. UI: `/settings/signing` (`SignerRulesHome`), Security → Linked signers, `DelegationRequestsPanel` + `DelegationRequestWatcher` (in-app notifications). A CLI Hub has no approver: no pairing, but rules and admin routes still work. Device-link, `/services/fabric/*`, identity clusters, and `IdentityCrossSign` are removed.
- **`npm run binaries:fetch`** — download pinned bitcoind (and lightningd when the platform has an official artifact) into `binaries/<platform>-<arch>/`.
- **`npm run binaries:fetch:all`** — same for every installer platform (darwin/linux/win).
- **`npm run build:desktop`** — **electron-builder** installers for the current OS (macOS dmg/zip, Windows NSIS, Linux AppImage/deb). Packs `binaries/` for that OS via `extraResources` when present. Then copies those artifacts into **`assets/downloads/`** for the **`/downloads`** FileBrowser. `build.files` must include **`contracts/`** and root **`constants.js`** (Node boot from `settings/local.js` / `services/hub.js`).
- **`npm run build:installers`** — browser bundle + `binaries:fetch:all` + electron-builder **mac / win / linux**. Cross-builds are best-effort; CI should still run native builders for codesign. After a successful pack, copies installers into **`assets/downloads/`** and writes **`index.json`** for the public **`/downloads`** FileBrowser.
- **`npm run build:desktop:dir`** — unpacked app under `dist/` for quick checks (no installer).

### Quick Start
```bash
npm install
npm start
```

Fast iteration without rebuilding the browser bundle: `npm run start:fast`. Local Hub + Fabric CLI workflows: **[docs/LOCAL_CLI_TESTING.md](docs/LOCAL_CLI_TESTING.md)**.

### `hub` command (npm installs)
`npm i -g @fabric/hub` installs `hub` (alias `fabric-hub`, for machines where GitHub's `hub` owns the name); `scripts/cli.js`. Data directory: `--data`, **`FABRIC_HUB_HOME`**, the desktop's `FABRIC_HUB_USER_DATA`, a directory already holding `stores/hub` (or this checkout), else `~/.fabric/hub`; the CLI runs from it, since the Hub resolves `stores/` and `binaries/` against the working directory. Settings resolve exactly as `scripts/hub.js` does (`functions/hubRuntimeSettings.js`, shared), which is why `settings/local.js` ships in the package.
- `hub setup` — the onboarding questions (prompts on a TTY; flags or `--yes` otherwise: `--name`, `--network`, `--preset`, `--[no-]listen`, `--bitcoin-rpc <url>` for your own bitcoind, `--[no-]lightning`, `--lightning-socket`, `--shared`, `--disk`, `--cost-per-byte`, `--[no-]tor`, `--tor-control`, `--tor-advertise`, `--[no-]binaries`). A checkout that already listens, or passes `-bind` / `-whitebind`, keeps inbound Bitcoin P2P unless `--no-listen`. The summary prints the bitcoind argv before anything is saved. Control-mode Tor is probed first; a refused ControlPort aborts. The body is `buildHubSetupInitialConfig`'s, same as the web. With this Hub running (its peering attestation names our identity key) it posts `/services/binaries` then `/settings`; stopped, it downloads binaries, signs the admin token with `SetupService` and the identity key for the chosen network, and seeds STATE itself. Refuses an already set up Hub. The token goes to `~/.fabric/hub-admin-token` unless `--no-save-token`.
- `hub start` (runs `scripts/hub.js`), `hub status`, `hub token [--save]` (mints from the identity key), `hub tor [status | enable [--control <[host:]port>] [--advertise] | disable]` (PUT `/settings/TOR_*` with the admin token when running, else STATE). `--json` on all. Tests: `tests/hubCli.test.js`.

### Bug reports (fatal errors)
On fatal Hub exits (failed startup, `uncaughtException`, `unhandledRejection`, main rejection), the console logs where to report: default **[hub.fabric.pub issues](https://github.com/FabricLabs/hub.fabric.pub/issues)**. Override with **`FABRIC_ISSUES_URL`**. The browser bundle also prints the hint on unhandled rejections and synchronous `Error` instances from `window.onerror` (see [`functions/fabricReportHint.js`](functions/fabricReportHint.js)).

### Operator Fabric identity (suite-wide)
Prefer the Fabric Environment from **`fabric setup`**: password-sealed `~/.fabric/wallet.json` (`FABRIC_PASSWORD`, idle lock via `FABRIC_LOCK_TIMEOUT_MINUTES`). Process env **`FABRIC_XPRV`** (xprv, or watch-only xpub/pubkey) then **`FABRIC_SEED`** / **`FABRIC_MNEMONIC`** override the wallet. Hub collapses mixed key bags with `@fabric/core/functions/fabricOperatorIdentity` (xprv-first). Optional local automation: **`local/fabric-operator-identity.json`** (gitignored) is a **fallback only** — `npm run operator-identity:init`, `operator-identity:emit-hub-config`, `operator-identity:sync`, `operator-identity:print-env`. Never commit identity files or `assets/config.local.js` when they contain secrets. Hub serves a `config.local.js` that sets `FABRIC_DEV_BROWSER_SEED` / `_PASSPHRASE` only to this machine (`createBrowserSecretsGuard`, mounted ahead of the static roots; others get a stub), and with `FABRIC_DEV_PUSH_BROWSER_IDENTITY` refuses its HTML shell to anything else.

**Application deploy** (genesis `CONTRACT_PUBLISH` / accept) lives in **application repos**. Hub playnet helpers may thin-forward to a sibling; see [docs/SIDECHAIN_AND_EXECUTION_INDEX.md](docs/SIDECHAIN_AND_EXECUTION_INDEX.md).

**Local faucet:** Beacon / Hub faucet funding of the browser local key is **regtest / desktop-local only** (`functions/fundLocalKeyFromHubFaucet.js`); do not enable on production shared hosts.

### Local monorepo (`@fabric/core`, `@fabric/http`, `@fabric/hub`)
**`package.json`** pins **`@fabric/core`** and **`@fabric/http`** from Git for CI and fresh clones. **`.npmrc`** sets **`allow-git=all`** (npm 12+): `allow-git=root` still fails during nested git-dep preparation when Hub/http resolve each other to commit SHAs. For day-to-day work with local trees (e.g. **`~/fabric`** and **`~/fabric-http`**), run **`npm run link:fabric`** once (or after `npm install` replaces symlinks). That script runs **`npm link`** in each repo and then **`npm link @fabric/core @fabric/http`** in the hub. Override paths with **`FABRIC_CORE`** and **`FABRIC_HTTP`**.

**`npm run desktop`** runs a preflight (`scripts/ensure-fabric-linked.js`) so missing deep modules (**`@fabric/http/types/distributedExecutionHttp`**, **`@fabric/core/types/machine`**, **`@fabric/core/types/beacon`**, **`@fabric/core/types/chain`** (`Chain.sidechain`)) fail fast with a **`npm run link:fabric`** hint.

```bash
# Typical layout: clones at ~/fabric and ~/fabric-http
npm install
npm run link:fabric
npm run desktop
# or: FABRIC_CORE=~/my-core FABRIC_HTTP=~/my-http npm run link:fabric
```

WebRTC uses native APIs in Bridge; **`types/swarm.js`** in fabric-http is a no-op stub (no **`peerjs`** npm stack).

Message / Peer security model and sparse-mesh notes: **`fabric/docs/MESSAGE_SECURITY.md`**.

Restore published deps by switching `@fabric/core` back to a git tag and `npm install` from a clean lockfile when not developing against a local Fabric tree.

### Testing
```bash
npm test           # Mocha tests in tests/
npm run coverage   # c8 coverage
```

### Build Commands
```bash
npm run build              # Build browser bundle
npm run build:semantic     # Copy the @fabric/http Semantic UI assets into assets/ (fabric-http-semantic)
npm run build:desktop      # Browser bundle + Electron installers (current platform)
npm run make:api           # Generate API.md from JSDoc
```

### Production and release
- **[docs/PRODUCTION_ROADMAP.md](docs/PRODUCTION_ROADMAP.md)** — living roadmap (browser wallet, crowdfunds/federation, Payjoin+Lightning). See also **[docs/PRODUCTION.md](docs/PRODUCTION.md)** and **[docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)**.

## Code Conventions
- **UI wording:** "Hub" is the desktop application (and the `Fabric Hub` brand); the thing it runs is a **Fabric node**. User-facing copy says "this Fabric node", "the Fabric node wallet", never "this Hub". A Fabric node needs Bitcoin and supports Lightning for payment channels. Code identifiers (`hub`, `HubInterface`, `[HUB]` log prefixes) keep their names.
- Use `'use strict';` at file top.
- Prefer `require()` over ES imports (CommonJS throughout).
- Emit events for state changes; UI subscribes via Bridge.
- Log with `[FABRIC:HUB]` or `[HUB]` prefix for server, `[BRIDGE]` for client.
- Error handling: wrap async operations in try/catch, emit `error` events.
- **JSDoc (`npm run make:api`):** Closure / jsdoc2md — no TypeScript `?:` inside `@param` object types; no trailing description on `@type {…}`. Same rules as `@fabric/core` ([fabric AGENTS.md](https://github.com/FabricLabs/fabric/blob/master/AGENTS.md) § JSDoc) when editing core via `link:fabric`.

### Startup Safety Notes
- Only run one Hub instance per machine/port set.
- If startup fails with `EADDRINUSE`, stop old `node scripts/hub.js` processes.
- Managed regtest: Hub **attaches** to a live Core on the configured RPC port (cookie auth) instead of spawn-or-die when the datadir lock is held (typical after a Node OOM / `pm2` crash loop). Do **not** kill a `bitcoind` whose datadir is another app (e.g. Sensemaker on `20444`).
- If managed bitcoind fails after abrupt shutdown and attach also fails, clear stale regtest lock files **only when no live process holds them**:
  - `stores/bitcoin-regtest/regtest/.lock`
  - `stores/bitcoin-regtest/regtest/blocks/.lock`
- If bitcoind reports the datadir lock is held and Hub cannot attach, stop the **Hub** orphan (`pgrep -fl 'datadir=./stores/bitcoin-regtest'`) then restart.
- Default Hub ZMQ `127.0.0.1:29500` must not collide with another Core on the same host; give each datadir its own `bitcoin.zmqPort`.
- If managed Core Lightning fails with `lightningd already running? Error locking PID file`, stop the old `lightningd` for `stores/lightning/hub` (or reboot the Hub after a clean `SIGTERM` so it tears down CLN).

## Pay-to-Distribute (L1)
When Bitcoin is available, distributing (storage contracts) requires an L1 payment:
1. `CreateDistributeInvoice({ documentId, amountSats, durationYears?, ... })` — returns `{ address, amountSats }`
2. Pay to the address (via Send Payment or external wallet)
3. `CreateStorageContract({ documentId, amountSats, txid, ... })` — verifies payment and creates contract

Publish remains free. The distribute amount is user-specified.

## RPC Surface (WebSocket / JSONCall)
Common methods include:
- peers: `ListPeers`, `AddPeer`, `RemovePeer`, `GetPeer`
- chat/files: `SendPeerMessage`, `SendOnion`, `SubmitChatMessage`, `EmitTombstone` (admin), `SendPeerFile`, `RelayFromWebRTC`
- documents: `CreateDocument`, `ListDocuments`, `GetDocument`, `PublishDocument`, `EditDocument`, `ListDocumentOffers`, `RefreshDocumentMarket`
- editable documents: `ListDocumentRevisions`, `CreateDocumentContract` (admin), `GetDocumentContract`, `GetDocumentProvenance`, `SubmitDocumentRevisionFrame` — HTTP: **GET** `/documents/:id/revisions`, **GET** `/documents/:id/provenance`, **POST** `/documents/:id/revisions { fabric }` (Bearer for publish frames; refuses a frame from another contract)
- distribute: `CreateDistributeInvoice`, `CreateStorageContract`
- bitcoin: `GetBitcoinStatus`, `ListBlocks`, `ListTransactions`, `SendPayment`, `VerifyBitcoinL1Payment`, `GenerateBlock`
- inventory and document exchanges: `RequestPeerInventory` third param `{ inventoryTarget?, inventoryRelayTtl? }` — `inventoryTarget` is the seller Fabric id when the first param is only a **relay**; hubs forward `INVENTORY_REQUEST` / `INVENTORY_RESPONSE` (`inventoryRelayTtl` default 6). Seller replies to the **immediate** TCP peer (relay-safe). A priced row is a **document exchange** listing (`sealed`, `exchange: 1`, `blobTotal`, `rateSats`; core `types/documentExchange`): the Hub lists priced documents on its Peer (`publishSealedDocument`, blob keys in `documents/<id>.sealed`, `functions/hubSealedDocument.js`), checks each funded L1 HTLC, reveals the exchange secret, and claims the coin itself (`bitcoin/exchange-claims.json`); buy through the market agent (`POST /services/market/agent/wants`). Admin `ListDocumentExchanges`. On-chain: `INVENTORY_HTLC_ONCHAIN.md`. The old inventory-HTLC sale (`ConfirmInventoryHtlcPayment`, `HTLC_KEY_REVEAL`, `ClaimInventoryHtlcOnChain`, `PayInventoryHtlc`, `RefundInventoryHtlc`, `OpenPurchasedDocument`) is removed; settle any open one by hand.
- payjoin (internal, admin): `CreatePayjoinSend`, `GetPayjoinSend`, `ListPayjoinSends`, `CancelPayjoinSend`, `CancelPayjoinSession`; public `ListPayjoinOperations`
- payjoin: `GetPayjoinStatus`, `CreatePayjoinDeposit`, `ListPayjoinSessions` (default `includeExpired`; each session includes **proposal summaries** with `proposalTxid` when known), `GetPayjoinSession`, `SubmitPayjoinProposal` — HTTP: **GET** `/services/payjoin`, **GET|POST** `/services/payjoin/sessions`, **GET** `/services/payjoin/sessions/:id`, **POST** `/services/payjoin/sessions/:id/proposals`, **POST** `/services/payjoin/sessions/:id/contribute` (admin; alias `…/acp-hub-boost`) (aliases: `/payments/payjoin/...`, `/services/bitcoin/payjoin/...`)
- coinjoin: `ListCoinjoinOffers`, `CreateCoinjoinOffer`, `StartCoinjoin`, `GetCoinjoinRound`, `CreateFidelityBond`, `ListFidelityBonds`, `RenewBondCertificate`, `RedeemFidelityBond` — HTTP: **GET** `/services/coinjoin`, **GET|POST** `/services/coinjoin/offers`, **GET|POST** `/services/coinjoin/rounds`, **GET** `/services/coinjoin/rounds/:roundId`, **GET|POST** `/services/coinjoin/bonds`, **POST** `/services/coinjoin/bonds/:bondId/certificate`, **POST** `/services/coinjoin/bonds/:bondId/redeem` (all but the GET status and offers need the admin Bearer)
- peering: `GetPeeringStatus`, `GetPeeringAttestation` — **GET** `/services/peering` (discovery + inline **`OracleAttestation`** signed by the Hub identity key), **GET** `/services/peering/attestation` (attestation body only). Uses the same `@type: 'OracleAttestation'` / `kind: 'PeeringCapability'` shape as other oracle-backed services (e.g. a price feed would use `kind: 'PriceQuote'`). See [`services/peering.js`](services/peering.js) and [`@fabric/core/types/oracle`](https://github.com/FabricLabs/fabric/blob/master/types/oracle.js).
- distributed execution: **GET** `/services/distributed/manifest` (program id/hash, allowed message types incl. `SIDECHAIN_STATE_PATCH`, `CONTRACT_PUBLISH`, `CONTRACT_MESSAGE`, optional federation policy + tracked-contracts summary), **GET** `/services/distributed/epoch` (beacon epoch summary, merkle, last commitment digest, contracts snapshot), **GET|POST** `/services/distributed/epoch/signatures` (pending Beacon Federation rounds / BIP340 submit — same as `ListPendingBeaconEpochSignatures` / `SubmitBeaconEpochSignature`). Core: **`Machine` + `Program`** + `functions/beaconFederationSigning` / `contractStateSigning` (contract-namespace tips; Hub must track tip kind changes) / `fabricProgramManifest` / `Chain.sidechain` (HTTP binder: `@fabric/http/types/distributedExecutionHttp`). Invite JSON: `@fabric/http/functions/federationContractInvite`. See [docs/DISTRIBUTED_CONTRACT_EXECUTION.md](docs/DISTRIBUTED_CONTRACT_EXECUTION.md). Sidechain state: `GetSidechainState`, `SubmitSidechainStatePatch` (`Chain.sidechain`). Tracked contracts: `ListTrackedApplicationContracts`, `AcceptTrackedApplicationContract` ([`functions/trackedApplicationContracts.js`](functions/trackedApplicationContracts.js)).
- contracts: `SubmitContractProposal` — relay `ContractProposal` (Merkle batched messages + JSON Patch + optional PSBT); wallet tx list labels include linked flows (`functions/txContractLabels.js`, persisted `fabric/tx-labels.json`); execution: `CreateExecutionContract`, `RunExecutionContract` ([`functions/fabricExecutionMachine.js`](functions/fabricExecutionMachine.js)) — `FabricOpcode` steps cannot reference `Ping`/`Pong` (transport keepalives only)

## Key Dependencies
- **`@fabric/core`** — Peer, Message, Key, Contract, Chain, Collection, Filesystem
- **`@fabric/http`** — HTTPServer with WebSocket support
- **WebRTC** — Browser mesh uses native `RTCPeerConnection` + Hub WebSocket signaling (`RegisterWebRTCPeer`, `SendWebRTCSignal`, etc.); no `peerjs` npm package
- **`react`** / **`semantic-ui-react`** — UI framework
- **`webpack`** — Browser bundling

## Testing Notes
- Tests live in `tests/` (not `stores/schemas/tests/` which are backups).
- `tests/fabricBridgeEnvelope.test.js` — reversible `GenericMessage` envelope helpers
- `tests/fabricMessageRegistry.test.js` — outer opcodes stay aligned with `@fabric/core` constants
- `tests/hub.http.js` — HTTP API tests
- `tests/hub.contracts.js` — Contract system tests
- `tests/hub.integration.js` — Integration tests
- `tests/browser.interface.test.js` — Puppeteer browser tests (page load, nav, routes). Requires Chrome: `npx puppeteer browsers install chrome`. Use `HUB_E2E=1` for full E2E with hub startup.
- `tests/hubSettingsMerge.test.js` — `hubSettingsMerge` vs `lodash.merge` for **`peers`**
- `tests/hub.document.network.e2e.test.js` / `tests/hub.fabric.epic.e2e.test.js` — multi-hub Fabric mesh RPC E2E (`npm run test:document-network`, `npm run test:fabric-epic`)
- `tests/hubDownloadsIndex.test.js` / `tests/fileBrowser.test.js` — `/downloads` index + FileBrowser listing

## Conventions
- CommonJS only (`require`, `module.exports`)
- `'use strict';` at top of files
- prefer explicit status/error objects over throwing in route handlers
- preserve existing log prefixes (`[HUB]`, `[FABRIC:HUB]`, `[BRIDGE]`, `[BITCOIN]`)
- Merging Hub settings over `settings/local.js`: use **`functions/hubSettingsMerge`** when overrides must set **`peers: []`** (or any explicit peer list). Plain **`lodash.merge`** combines arrays by index, so an empty `peers` array does **not** remove default seeds from `local.js`.

## Verification Commands
```bash
npm run ci              # release gate: build + unit tests (needs @fabric/core with publishedDocumentEnvelope, or sibling ../fabric checkout)
npm run binaries:fetch  # pinned bitcoind (+ lightningd when official) for this OS into binaries/
npm run build:installers  # SPA + installers, then assets/downloads for /downloads
npm run build
npm test
npm run test:unit          # Excludes browser tests
npm run test:browser       # Browser tests (static server; needs Chrome)
npm run test:e2e-browser   # Full E2E: starts hub, runs browser tests
npm run test:e2e-webrtc
npm run test:e2e-payjoin
npm run test:e2e-payjoin-l1      # managed regtest: fund deposit address + BIP78 proposal (opt-in; needs bitcoind)
npm run test:e2e-core-features-l1  # three-hub registry + app contract + document market + WebRTC spokes on L1 (opt-in; needs bitcoind)
npm run test:e2e-all-browser   # Chained: HUB_E2E browser + payjoin + webrtc + L1 contracts suite (`test:e2e-contracts-l1`; needs Hub w/ Bitcoin + admin token unless blocked)
npm run test:stack             # Full stack: `ci` + `test:lightning` + `test:webrtc` + `test:e2e-all-browser`
npm run test:stack:no-l1       # Same as test:stack but skips on-chain L1 JSON-RPC suite (FABRIC_STACK_SKIP_L1_CONTRACTS)
npm run test:lightning     # L2 HTTP stub + bitcoinClient helpers (no lightningd)
npm run bitcoin:addnode -- --help   # managed regtest: bitcoin-cli addnode helper (see BITCOIN_NETWORKS.md)
npm run report:dependency-trees     # `npm ls` JSON + ASCII trees for @fabric/hub, $FABRIC_CORE (default ~/fabric-clean), $FABRIC_HTTP (default ~/fabric-http) → reports/dependency-trees/
# Optional: probe LAN mainnet Core (default host 192.168.50.5:8332); requires FABRIC_MAINNET_RPC_SMOKE=1 and RPC auth
FABRIC_MAINNET_RPC_SMOKE=1 BITCOIN_RPC_USER=… BITCOIN_RPC_PASSWORD=… npm run test:smoke-mainnet-rpc
```

## Structure
```text
hub.fabric.pub/
├── assets/           # Static files (HTML, CSS, bundles)
├── binaries/         # Pinned bitcoind / lightningd (gitignored blobs; README tracked)
├── build/            # electron-builder icons (see build/README.md)
├── types/            # Hub extensions of Fabric types (e.g. LightningChannel)
├── components/       # React UI components
├── routes/           # HTTP route handlers
├── scripts/          # Entry points and build scripts (incl. `desktop.js` / `hub.js`)
├── services/         # Core services (Hub, Fabric)
├── settings/         # Configuration files
├── stores/           # Persistent storage
├── tests/            # Test suites
└── webpack.config.js # Browser bundle config
```

## Fabric ecosystem workflow (shared)
This repo is **4 of 6 — @fabric/hub (depends on core, http)** in the Fabric dependency order. Before installing or testing, read [docs/agents/](docs/agents/README.md):
- **Install** with `npm run report:install` (fresh lock, latest Git pins; log in `reports/install.log`).
- **Strictly serial:** one install or test run at a time across all Fabric repos, top down (core → http → discord → hub → passport → star-citizen). Stop on upstream failure.
- **Consolidate** into common APIs; Core messaging stays free of HTTP, HTTP is an adapter ([API_CONSOLIDATION.md](docs/agents/API_CONSOLIDATION.md)).
