'use strict';

// Dependencies
const merge = require('lodash.merge');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const net = require('net');
const dns = require('dns').promises;
const { AsyncLocalStorage } = require('async_hooks');

/** Per-request loopback flag for HTTP JSON-RPC (avoids racing a Hub instance field). */
const _rpcHttpLocalStore = new AsyncLocalStorage();

const { resolveAppAssetsDir } = require('@fabric/http');

/** Read-only static root (see `resolveAppAssetsDir` on `@fabric/http`). */
function hubAssetsDir () {
  return resolveAppAssetsDir(__dirname, { envVar: 'FABRIC_HUB_APP_ROOT' });
}

/** Writable store root (Electron: FABRIC_HUB_USER_DATA). */
function hubStoreRoot () {
  return process.env.FABRIC_HUB_USER_DATA || process.cwd();
}

/**
 * Resolve an absolute path under the writable store root.
 * @param {string} p
 * @returns {string}
 */
function resolveStorePath (p) {
  if (!p) return hubStoreRoot();
  return path.isAbsolute(p) ? p : path.resolve(hubStoreRoot(), p);
}
const bs58check = require('bs58check');

function getHubSetupUiSecretTrimmed () {
  const s = process.env.FABRIC_HUB_SETUP_UI_SECRET;
  return typeof s === 'string' ? s.trim() : '';
}

function timingSafeSha256Utf8Match (provided, expected) {
  try {
    const ph = crypto.createHash('sha256').update(String(provided ?? ''), 'utf8').digest();
    const eh = crypto.createHash('sha256').update(String(expected ?? ''), 'utf8').digest();
    return ph.length === eh.length && crypto.timingSafeEqual(ph, eh);
  } catch (_) {
    return false;
  }
}
const bitcoinCoreMessage = require('../functions/bitcoinCoreMessage');
const { bitcoindRpcAccess } = require('../functions/bitcoindRpcPolicy');
const delegationFrames = require('@fabric/core/types/delegation');
const bitcoinFaucetCapability = require('../functions/bitcoinFaucetCapability');
const { SATS_PER_BTC, FEATURE_FLAGS, publicFeatureFlags } = require('../constants');
const {
  HUB_START_PHASES,
  resolveStartPhases,
  runHubStartPhase
} = require('../functions/hubLifecycle');
const {
  allowedHostsFromSettings,
  buildContentSecurityPolicy,
  createBrowserSecretsGuard,
  createLoopbackHostGuard,
  createWebSocketOriginCheck,
  isTrustedLoopbackRequest,
  isCrossOriginRead,
  webSocketOriginsFromEnv
} = require('../functions/hubHttpLocalTrust');
const documentContentKey = require('../functions/documentContentKey');
const documentInventoryMarket = require('../functions/documentInventoryMarket');
const parseFilesystemJson = require('../functions/parseFilesystemJson');
const { withDefaultSeedPeers } = require('../functions/hubDefaultPeers');
const { looksLikeBulkSecurityAdvisory } = require('../functions/bulkSecurityAdvisory');
const { isOperatorAdminToken } = require('../functions/operatorAdminToken');
const { hubServerKeys } = require('../functions/hubAccount');
const hubHeapBounds = require('../functions/hubHeapBounds');
const hubHeapTelemetry = require('../functions/hubHeapTelemetry');
const { createSerialQueue, createSingleFlight } = require('../functions/hubWorkQueues');
const {
  installFilesystemPublishHeapGuard
} = require('../functions/hubFilesystemPersist');
const {
  shouldStartManagedLightning,
  lightningdOnPath
} = require('../functions/hubLightningGate');
const {
  applyManagedNodeBinariesToProcessEnv,
  bitcoindAvailable,
  lightningdAvailable,
  getManagedBinariesStatus,
  installManagedBinaries
} = require('../functions/hubManagedBinaries');
const { checkManagedBinariesRemote } = require('../functions/hubManagedBinariesRemoteCheck');
const {
  isManagedBitcoinSpawnEarlyExit,
  wrapBitcoinRpcProbeCandidatesForPort
} = require('../functions/bitcoinManagedAttach');

// Fabric Types
const Chain = require('@fabric/core/types/chain'); // fabric chains
const Collection = require('@fabric/core/types/collection');
const Contract = require('@fabric/core/types/contract');
const Filesystem = require('@fabric/core/types/filesystem');
const Key = require('@fabric/core/types/key'); // fabric keys
const Watchtower = require('@fabric/core/services/watchtower');
const Logger = require('@fabric/core/types/logger');
const Message = require('@fabric/core/types/message');
/** Ping/pong keep genesis parent. Durable Hub log frames (including GENESIS_MESSAGE) chain AMP `parent`. */
const HUB_PARENT_CHAIN_SKIP = new Set([
  'Ping',
  'Pong',
  'P2P_PING',
  'P2P_PONG'
]);
const Peer = require('@fabric/core/types/peer');
const Service = require('@fabric/core/types/service');
const Token = require('@fabric/core/types/token'); // fabric tokens
const Worker = require('@fabric/core/types/worker');
const Actor = require('@fabric/core/types/actor');
const Entity = require('@fabric/core/types/entity');
const Tree = require('@fabric/core/types/tree');
const Bitcoin = require('@fabric/core/services/bitcoin');
const Lightning = require('@fabric/core/services/lightning');
const Beacon = require('../contracts/beacon');
const PayjoinService = require('../services/payjoin');
const { parseBitcoinUri: parseBip21Uri } = require('@fabric/core/functions/bip21');
const EmailService = require('../services/email');
const PeeringService = require('../services/peering');
const ChallengeService = require('../services/challenge');
const MarketService = require('../services/market');
const BlockRelay = require('../services/blockRelay');
const CoinjoinService = require('../services/coinjoin');
const FederationsService = require('../services/federations');
const DocumentContractsService = require('../services/documentContracts');
const {
  DOCUMENT_REVISION_TYPE,
  DOCUMENT_PROVENANCE_TYPE,
  isDocumentContractDefinition,
  parseDocumentContractFrame
} = require('@fabric/core/types/document');
const { pubkeyXOnly } = require('@fabric/core/types/key');
const fabricMessageView = require('../functions/fabricMessageView');
const { isHttpSharedModeEnabled } = require('../functions/httpSharedMode');
const { mergeFabricPeersWithWebRtcRegistry } = require('../functions/mergeFabricPeersWithWebRtcRegistry');
const {
  peerMeshAliasRegistryPatch,
  peerNicknameRegistryPatch,
  findFabricPeerRow
} = require('../functions/peerIdentity');
const hubCollaboration = require('../functions/hubCollaboration');

// Fabric HTTP
const HTTPServer = require('@fabric/http/types/server');
const FabricDistributedExecutionHTTP = require('../functions/fabricDistributedExecutionHttp');
const DistributedExecution = require('../functions/fabricDistributedExecution');
const {
  P2P_PEERING_OFFER,
  P2P_PEER_GOSSIP,
  P2P_PEER_ALIAS,
  MAX_PEERS,
  HEADER_SIZE,
  MAX_MESSAGE_SIZE,
  P2P_CHAIN_SYNC_REQUEST,
  BITCOIN_DUST_SATS = 546,
  HTLC_CLAIM_VBYTES = 170,
  HTLC_MINIMUM_SATS = 716,
  INVENTORY_RESPONSE_PAGE_BYTES = MAX_MESSAGE_SIZE - 2048
} = require('@fabric/core/constants');
const { fitHubNetworkStatus, redactNetworkStatusForPublic } = require('../functions/hubNetworkStatus');
const { paginateInventoryItems } = require('@fabric/core/types/documentBook');

// JSONCall / JSONCallResult envelope (method, hash, ids) around a status body.
const NETWORK_STATUS_MAX_BYTES = MAX_MESSAGE_SIZE - 1024;
// Peer connects and closes come in bursts; one status push per window is plenty.
const NETWORK_STATUS_PUSH_MS = 1000;
// A drain marks dozens of frames delivered; coalesce them into one queue write.
const CONTRACT_MESSAGE_QUEUE_FLUSH_MS = 1000;
// Without core `peer:session`, how often and how long to wait for a session to name a new connection.
const MAILBOX_IDENTITY_POLL_MS = 250;
const MAILBOX_IDENTITY_WAIT_MS = 10000;
// Walk the whole UTXO set; on signet and mainnet they outlast core's 15 s RPC timeout.
const BITCOIN_SLOW_RPC_METHODS = new Set(['scantxoutset', 'gettxoutsetinfo']);
// Core asks for `gettxoutsetinfo` on every block; one shared call per window is plenty.
const BITCOIN_TXOUTSET_CACHE_MS = 30000;
// Above this many transactions, `getrawmempool true` is too large to fetch per status.
const BITCOIN_VERBOSE_MEMPOOL_MAX_TXS = 2000;

// Hard limits and validation patterns
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024; // 8 MiB per document/file payload
const FABRIC_BITCOIN_BLOCK_DOC_MIME = 'application/x-fabric-bitcoin-block+json';
const FABRIC_BITCOIN_TX_DOC_MIME = 'application/x-fabric-bitcoin-transaction+json';
/** Full raw Bitcoin block, consensus serialization (opt-in `documentRawBlocks`). */
const FABRIC_BITCOIN_RAW_BLOCK_DOC_MIME = 'application/x-bitcoin-block';
/** Skip per-tx Fabric documents when a block has more than this many txs (mainnet safety). */
const BITCOIN_TX_DOC_INDEX_MAX_TXS = 2000;
const DEFAULT_DISTRIBUTE_FEE_SATS = Number(process.env.FABRIC_DISTRIBUTE_FEE_SATS || 1000);
/**
 * Body field `confirmPhrase` for {@link Hub#_handleSettingsSelfDestructRequest} must match exactly (admin-only).
 * Wipes writable `stores/` and `logs/` under {@link hubStoreRoot} after {@link Hub#stop}.
 */
const HUB_SELF_DESTRUCT_CONFIRM_PHRASE = 'DELETE ALL HUB DATA';
const MAX_ADDRESS_LENGTH = 256;
const PEER_ADDRESS_RE = /^[^:]+:\d+$/;
// How long a redial peer's resolved addresses are trusted before looking the name up again.
const PEER_HOST_LOOKUP_TTL_MS = 5 * 60 * 1000;
const FABRIC_PEERING_OFFER_INTERVAL_MS = Number(process.env.FABRIC_PEERING_OFFER_INTERVAL_MS || 30000);
/** Document ids are content hashes or actor ids: no dots or separators. */
const SAFE_DOCUMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const INVENTORY_HTLC_MAX_SETTLEMENTS = 2000;
const INVENTORY_HTLC_MAX_PER_REQUESTER = 512;
const INVENTORY_HTLC_CLAIM_INTERVAL_MS = 60 * 1000;
const INVENTORY_HTLC_CLAIM_ATTEMPTS = 20;
// An unconfirmed claim this close to the refund lock is replaced with a higher fee, once a block.
const INVENTORY_HTLC_CLAIM_BUMP_BLOCKS = 12;
const PURCHASE_INVOICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PURCHASE_INVOICE_MAX = 5000;
const PURCHASE_INVOICE_PER_MINUTE = 60;
const PURCHASE_INVOICE_UNPAID_MS = 60 * 60 * 1000;
const INCOMING_FILE_WINDOW_MS = 60 * 60 * 1000;
const INCOMING_FILE_BYTES_PER_HOST = 64 * 1024 * 1024;
const INCOMING_FILE_BYTES_TOTAL = 256 * 1024 * 1024;
const INVENTORY_HTLC_TTL_MS = 48 * 3600 * 1000;
/** Blocks a seller needs before the refund lock to get its claim confirmed; no delivery inside them. */
const INVENTORY_HTLC_CLAIM_MARGIN_BLOCKS = 6;
/** A buyer pays a quote only while this many blocks remain before its refund lock. */
const INVENTORY_HTLC_MIN_PAY_BLOCKS = 2 * INVENTORY_HTLC_CLAIM_MARGIN_BLOCKS;
/** Most blocks walked back to find a mined payment on a node without txindex (the longest HTLC lock). */
const L1_TX_BLOCK_SEARCH_MAX = 10000;
/** Max Fabric hops for relayed P2P_FILE_SEND chunks (per chunk, decremented each forward). */
const INVENTORY_FILE_RELAY_TTL = 8;
/** Max WebRTC→Fabric relay hops (envelope.hops length) before refusing to fan out. */
const WEBRTC_RELAY_MAX_HOPS = Number(process.env.FABRIC_WEBRTC_RELAY_MAX_HOPS || 32);
/** Per WebRTC peer id: max RelayFromWebRTC fan-outs per second (DoS guard). */
const WEBRTC_RELAY_MAX_PER_SEC = Number(process.env.FABRIC_WEBRTC_RELAY_MAX_PER_SEC || 48);
const WORK_QUEUE_STRATEGIES = new Set(['highest_value_first', 'fifo', 'oldest_high_value_first']);
const Htlc = require('@fabric/core/types/htlc');
const { TAPROOT_INTERNAL_NUMS, networkForFabricName } = require('@fabric/core/types/policy');
const txContractLabels = require('../functions/txContractLabels');
const psbtFabric = require('../functions/psbtFabric');
const contractProposalExchange = require('../functions/contractProposalExchange');
const { runExecutionProgram, executionProgramDigest } = require('../functions/fabricExecutionMachine');
const { computeExecutionRunCommitmentHex, buildExecutionRunOutput } = require('../functions/executionRunCommitment');
const { gateExecutionRegistryCreate } = require('../functions/executionRegistryGate');
const { anchorExecutionCommitmentRegtest } = require('../functions/bitcoinExecutionAnchor');
const {
  publishFabricHallmarkFromState,
  normalizeContractIdHex
} = require('../functions/fabricHallmarkBitcoin');
const { validateEnvelopeV1, buildGenericMessageFromEnvelope } = require('../functions/fabricMessageEnvelope');
const inventoryRelay = require('../functions/inventoryRelay');
const documentFileShare = require('../functions/documentFileShare');
const {
  FABRIC_DOCUMENT_OFFER,
  FABRIC_DOCUMENT_OFFER_RESPONSE,
  isDocumentInventoryResponseType,
  firstClassInventoryWireType
} = require('../functions/fabricDocumentOfferEnvelope');
const publishedDocumentEnvelope = require('../functions/publishedDocumentEnvelope');
const documentPaymentHash = require('../functions/documentPaymentHash');
const sidechainState = require('../functions/sidechainState');
const trackedApplicationContracts = require('../functions/trackedApplicationContracts');
const contractStatechains = require('../functions/contractStatechains');
const contractMessageQueue = require('../functions/contractMessageQueue');
const beaconNetworkGuard = require('@fabric/core/functions/beaconNetworkGuard');
const beaconFederationSigning = require('@fabric/core/functions/beaconFederationSigning');
let beaconContractDefinition = null;
try {
  beaconContractDefinition = require('@fabric/core/functions/beaconContractDefinition');
} catch (_) {
  beaconContractDefinition = null;
}
const { normalizeP2pChatMessage, chatActorIdOf } = require('../functions/fabricChatNormalize');
const {
  buildInnerWireBuffer,
  wrapPeerP2pRelay
} = require('../functions/fabricWebRtcP2pRelay');
const documentOfferEscrow = require('../functions/documentOfferEscrow');
const federationContractInvite = require('../functions/federationContractInvite');
const federationVault = require('../functions/federationVault');
const federationRegistry = require('../functions/federationRegistry');
const { normalizeFederationSignatureScheme } = require('../functions/federationSignatureScheme');
const crowdfundingTaproot = require('../functions/crowdfundingTaproot');
const { DOCUMENT_OFFER } = require('../functions/messageTypes');
const Federation = require('@fabric/core/types/federation');

// Hub Services
const Fabric = require('../services/fabric');
const SetupService = require('../services/setup');
const HubTor = require('../services/tor');
const { applyTorSetup, normalizeTorSettings } = require('../functions/hubTor');
const { loadOrCreateOnionKey } = require('../functions/torOnionKey');
const {
  applyHubBitcoinRuntimeFromSetup,
  buildHubSetupInitialConfig,
  isExplicitFalse
} = require('../functions/hubBitcoinSetup');
const { seedHubStoresAfterSetup } = require('../functions/hubSetupStores');
const payjoinReceiverContribution = require('../functions/payjoinReceiverContribution');
const payjoinInternalOperations = require('../functions/payjoinInternalOperations');
const { isPrivateHost } = require('../functions/payjoinEndpointPolicy');
const hubNetworkJoin = require('../functions/hubNetworkJoin');

/** `receiverContribution` (or legacy `autoAcpBoost`) from a request body; undefined = service default. */
function payjoinContributionFlag (body = {}) {
  const value = body.receiverContribution != null ? body.receiverContribution : body.autoAcpBoost;
  return value != null ? !!value : undefined;
}
const { mountHubPassport, mountHubPassportPeer, hubRequestSession, hubPinnedOrigins } = require('../functions/hubPassport');
const { mountFabricDelegateHub, passportExtensionIds } = require('../functions/fabricDelegateHub');
// const Queue = require('../types/queue');

// Routes (Request Handlers)
const ROUTES = require('../routes');

/**
   * Defines the Hub service, known as `@fabric/hub` within the network.
   *
   * NOTE: the Hub currently exposes its JSON-RPC surface (WebSocket JSONCall
   * and HTTP `POST /services/rpc`) without authentication. It is intended to run in
   * trusted or development environments. Do not expose a Hub instance
   * directly to untrusted networks without an appropriate proxy, firewall,
   * or additional auth layer in front of it.
 */
class Hub extends Service {
  /**
   * Create an instance of the {@link Hub} service.
   * @param {Object} [settings] Settings for the Hub instance.
   * @returns {Hub} Instance of the {@link Hub}.
   */
  constructor (settings = {}) {
    super(settings);

    // Settings
    // TODO: extract defaults to `settings/default.json`
    // Public mesh seeds when the caller does not pass `peers`. An explicit list
    // (including `[]`) is kept. hub.fabric.pub's own settings omit self.
    const callerSetPeers = !!(settings && Object.prototype.hasOwnProperty.call(settings, 'peers'));
    this.settings = merge({
      alias: '@fabric/hub',
      crawl: false,
      clock: 0,
      debug: false,
      seed: null,
      port: 7777,
      // Persistent peer registry (LevelDB) enabled by default.
      // Override with FABRIC_HUB_PEERS_DB if a custom path is needed.
      peersDb: process.env.FABRIC_HUB_PEERS_DB || ((process.env.NODE_ENV === 'test') ? null : 'stores/hub/peers'),
      precision: 8, // precision in bits for floating point compression
      persistent: true,
      path: './logs/hub.fabric.pub',
      frequency: 0.01, // Hz (once every ~100 seconds)
      fs: {
        path: `stores/hub`
      },
      http: {
        hostname: 'localhost',
        listen: true,
        port: 8080,
        /**
         * Forwarded into @fabric/http `HTTPServer` `settings.payments` (402 + `X-Fabric-Payment-Request`).
         * **On by default.** Disable with `FABRIC_HTTP_PAYMENTS_ENABLED=0` or `false`.
         * Published documents with **`purchasePriceSats` > 0** always get the JSON **`GET /documents/:id`** wall when enabled.
         */
        payments: {
          enabled: !(
            process.env.FABRIC_HTTP_PAYMENTS_ENABLED === '0' ||
            process.env.FABRIC_HTTP_PAYMENTS_ENABLED === 'false'
          ),
          lightningL402:
            process.env.FABRIC_HTTP_PAYMENTS_LIGHTNING_L402 === '1' ||
            process.env.FABRIC_HTTP_PAYMENTS_LIGHTNING_L402 === 'true',
          // Opt-in only — keep /services/test off unless explicitly enabled (or legacy hide=false).
          exposePaymentTestRoute:
            process.env.FABRIC_HTTP_PAYMENTS_EXPOSE_TEST_ROUTE === '1' ||
            process.env.FABRIC_HTTP_PAYMENTS_EXPOSE_TEST_ROUTE === 'true' ||
            (
              process.env.FABRIC_HTTP_PAYMENTS_HIDE_TEST_ROUTE === '0' ||
              process.env.FABRIC_HTTP_PAYMENTS_HIDE_TEST_ROUTE === 'false'
            ),
          detail: process.env.FABRIC_HTTP_PAYMENTS_DETAIL || 'Complete payment to continue.',
          description: process.env.FABRIC_HTTP_PAYMENTS_DESCRIPTION || 'Fabric access'
        }
      },
      routes: [
        // TODO: define all resource routes at the Resource level
        { method: 'GET', route: '/contracts', handler: ROUTES.contracts.list.bind(this) },
        { method: 'GET', route: '/contracts/:id', handler: ROUTES.contracts.view.bind(this) },
        { method: 'GET', route: '/documents', handler: ROUTES.documents.list.bind(this) },
        { method: 'GET', route: '/documents/:id', handler: ROUTES.documents.view.bind(this) },
        { method: 'GET', route: '/messages', handler: ROUTES.messages.list.bind(this) },
        { method: 'GET', route: '/messages/:id', handler: ROUTES.messages.view.bind(this) }
      ],
      commitments: [],
      constraints: {
        tolerance: 100, // 100ms
        memory: {
          max: Math.pow(2, 26) // ~64MB RAM
        },
        relay: {
          relayTtlDefault: Number(process.env.FABRIC_RELAY_TTL_DEFAULT || 8),
          maxPerSecPerPeer: Number(process.env.FABRIC_RELAY_MAX_PER_SEC || 24),
          maxDedupEntries: Number(process.env.FABRIC_RELAY_MAX_DEDUP || 50000)
        }
      },
      agents: null,
      services: [
        'bitcoin'
      ],
      bitcoin: {
        enable: true,
        mode: 'rpc',
        managed: false,
        network: process.env.FABRIC_BITCOIN_NETWORK || (process.env.NODE_ENV === 'test' ? 'regtest' : 'mainnet'),
        host: process.env.FABRIC_BITCOIN_HOST || '127.0.0.1',
        rpcport: Number(process.env.FABRIC_BITCOIN_RPC_PORT || 8332),
        /** Managed bitcoind: accept inbound P2P on the network’s default port unless set to `false` (tests use custom ports + `listen: false`). */
        listen: true,
        username: process.env.FABRIC_BITCOIN_USERNAME || process.env.BITCOIN_RPC_USER || '',
        password: process.env.FABRIC_BITCOIN_PASSWORD || process.env.BITCOIN_RPC_PASS || '',
        debug: false,
        startTimeoutMs: Number(process.env.FABRIC_BITCOIN_START_TIMEOUT_MS || 10000)
      },
      payjoin: {
        enable: process.env.FABRIC_PAYJOIN_ENABLE ? process.env.FABRIC_PAYJOIN_ENABLE !== 'false' : true,
        endpointBasePath: process.env.FABRIC_PAYJOIN_BASE_PATH || '/services/payjoin',
        defaultSessionTTLSeconds: Number(process.env.FABRIC_PAYJOIN_SESSION_TTL_SECONDS || 1800),
        maxOpenSessions: Number(process.env.FABRIC_PAYJOIN_MAX_OPEN_SESSIONS || 256),
        beaconFederationXOnlyHex: String(process.env.FABRIC_PAYJOIN_BEACON_FEDERATION_XONLY_HEX || ''),
        publicOrigin: process.env.FABRIC_HUB_PUBLIC_ORIGIN || process.env.FABRIC_PUBLIC_ORIGIN || '',
        receiverContribution: (process.env.FABRIC_PAYJOIN_RECEIVER_CONTRIBUTION || process.env.FABRIC_PAYJOIN_AUTO_ACP) != null
          ? ['1', 'true'].includes(String(process.env.FABRIC_PAYJOIN_RECEIVER_CONTRIBUTION || process.env.FABRIC_PAYJOIN_AUTO_ACP))
          : null,
        bip77MailboxExperimental: process.env.FABRIC_PAYJOIN_BIP77_MAILBOX !== '0' &&
          process.env.FABRIC_PAYJOIN_BIP77_MAILBOX !== 'false',
        requireOwnedReceiveAddress: true,
        maxProposalsPerSession: 3,
        internal: {
          enable: ['1', 'true'].includes(String(process.env.FABRIC_PAYJOIN_INTERNAL || '').toLowerCase()),
          operations: {},
          timeoutMs: Number(process.env.FABRIC_PAYJOIN_SEND_TIMEOUT_MS || 30000),
          maxAdditionalFeeContributionSats: Number(process.env.FABRIC_PAYJOIN_MAX_FEE_CONTRIBUTION_SATS || 1000),
          maxResponseBytes: 100000,
          allowInsecureEndpoints: null
        }
      },
      email: {
        enable: process.env.FABRIC_EMAIL_ENABLE === 'true' || process.env.FABRIC_EMAIL_ENABLE === '1',
        transport: process.env.FABRIC_EMAIL_TRANSPORT || null,
        host: process.env.FABRIC_EMAIL_SMTP_HOST || null,
        port: Number(process.env.FABRIC_EMAIL_SMTP_PORT || 587),
        secure: process.env.FABRIC_EMAIL_SMTP_SECURE === '1' || process.env.FABRIC_EMAIL_SMTP_SECURE === 'true',
        requireTLS: process.env.FABRIC_EMAIL_SMTP_REQUIRE_TLS === '1' || process.env.FABRIC_EMAIL_SMTP_REQUIRE_TLS === 'true',
        ignoreTLS: process.env.FABRIC_EMAIL_SMTP_IGNORE_TLS === '1' || process.env.FABRIC_EMAIL_SMTP_IGNORE_TLS === 'true',
        auth: (process.env.FABRIC_EMAIL_SMTP_USER || '')
          ? { user: process.env.FABRIC_EMAIL_SMTP_USER, pass: process.env.FABRIC_EMAIL_SMTP_PASS || '' }
          : null,
        key: process.env.FABRIC_EMAIL_POSTMARK_KEY || null,
        defaultFrom: process.env.FABRIC_EMAIL_FROM || null
      },
      peering: {
        enable: process.env.FABRIC_PEERING_ENABLE ? process.env.FABRIC_PEERING_ENABLE !== 'false' : true,
        endpointBasePath: process.env.FABRIC_PEERING_BASE_PATH || '/services/peering'
      },
      challenge: {
        enable: process.env.FABRIC_CHALLENGE_ENABLE ? process.env.FABRIC_CHALLENGE_ENABLE !== 'false' : true,
        persistPath: process.env.FABRIC_CHALLENGE_PERSIST_PATH || 'fabric/storage-challenges.json'
      },
      /**
       * Optional Document Market: persist peer inventories and republish held files at a markup.
       * Off by default. See `functions/documentInventoryMarket.js`.
       */
      documents: {
        market: {
          accumulatePeerInventories: process.env.FABRIC_DOCUMENT_MARKET_ACCUMULATE === '1'
            || process.env.FABRIC_DOCUMENT_MARKET_ACCUMULATE === 'true',
          republishWithMarkup: process.env.FABRIC_DOCUMENT_MARKET_REPUBLISH === '1'
            || process.env.FABRIC_DOCUMENT_MARKET_REPUBLISH === 'true',
          markupBps: Number(process.env.FABRIC_DOCUMENT_MARKET_MARKUP_BPS || 1000),
          markupSats: Number(process.env.FABRIC_DOCUMENT_MARKET_MARKUP_SATS || 0),
          minPriceSats: Number(process.env.FABRIC_DOCUMENT_MARKET_MIN_PRICE_SATS || 0)
        },
        // A sale delivers once its payment has this many confirmations; 0 delivers from the mempool.
        minPaymentConfirmations: process.env.FABRIC_DOCUMENT_MIN_CONFIRMATIONS != null && process.env.FABRIC_DOCUMENT_MIN_CONFIRMATIONS !== ''
          ? Number(process.env.FABRIC_DOCUMENT_MIN_CONFIRMATIONS)
          : 1
      },
      distributed: {
        enable: process.env.FABRIC_DISTRIBUTED_HTTP_ENABLE ? process.env.FABRIC_DISTRIBUTED_HTTP_ENABLE !== 'false' : true,
        programId: process.env.FABRIC_DISTRIBUTED_PROGRAM_ID || '@fabric/hub',
        programHash: process.env.FABRIC_DISTRIBUTED_PROGRAM_HASH || null,
        federation: {
          threshold: Math.max(1, Number(process.env.FABRIC_DISTRIBUTED_FEDERATION_THRESHOLD || 1)),
          validators: [],
          signatureScheme: 'schnorr'
        }
      },
      beacon: {
        enable: true,
        // Regtest: 1 block per 10 min. Non-regtest: 1 event per block (block-listener mode).
        interval: Number(process.env.FABRIC_BEACON_INTERVAL_MS || 600000),
        regtestOnly: false
      },
      lightning: {
        // Stub mode: return available + fake create/decode/pay for UI testing.
        stub: process.env.FABRIC_LIGHTNING_STUB === 'true' || process.env.FABRIC_LIGHTNING_STUB === '1'
      },
      state: {
        status: 'INITIALIZED',
        agents: {},
        collections: {
          documents: {},
          contracts: {},
          messages: {},
          chain: {}
        },
        counts: {
          documents: 0,
          messages: 0
        },
        services: {
          bitcoin: {},
          payjoin: {
            available: false,
            sessions: 0
          },
          email: {
            enabled: false,
            configured: false,
            transport: null
          },
          peering: {
            available: false
          },
          challenge: {
            available: false,
            count: 0
          }
        }
      },
      crawlDelay: 2500,
      interval: 86400 * 1000,
      shutdownTimeoutMs: Number(process.env.FABRIC_HUB_SHUTDOWN_TIMEOUT_MS || 10000),
      verbosity: 2,
      verify: true,
      workers: 1,
      distributeFeeSats: DEFAULT_DISTRIBUTE_FEE_SATS,
    }, settings);

    if (!callerSetPeers) this.settings.peers = withDefaultSeedPeers(this.settings.peers);

    // Test stability: do not dial production Hub seeds from mocha. Opt in with
    // FABRIC_TEST_ALLOW_DEFAULT_PEERS=1. `merge({}, settings/local.js)` otherwise
    // keeps hub.fabric.pub / relay.goon.vc / sensemaker.io in `peers`.
    const runningUnderMocha = Array.isArray(process.argv) && process.argv.some((arg) => /mocha/i.test(String(arg)));
    const runningUnderTests = process.env.NODE_ENV === 'test' || runningUnderMocha;
    if (runningUnderTests && process.env.FABRIC_TEST_ALLOW_DEFAULT_PEERS !== '1') {
      const raw = Array.isArray(this.settings.peers) ? this.settings.peers : [];
      // `merge({}, settings/local.js, { http: … })` keeps production seed hosts.
      // Dialing them from mocha on a deploy host is wrong; keep only explicit extras.
      const notSeed = (p) => {
        const s = String(p || '').replace(/^[^@]+@/, '').trim();
        return s && !/^(hub\.fabric\.pub|relay\.goon\.vc|sensemaker\.io)(?::\d+)?$/i.test(s);
      };
      this.settings.peers = raw.filter(notSeed);
      if (Array.isArray(this.settings.redialPeers)) this.settings.redialPeers = this.settings.redialPeers.filter(notSeed);
    }
    if (runningUnderTests && process.env.FABRIC_TEST_ALLOW_HOST_HTTP_BIND !== '1') {
      // `settings/local.js` copies FABRIC_HUB_INTERFACE / INTERFACE / FABRIC_INTERFACE
      // at require time. Mocha suites connect to 127.0.0.1, so inherit those on a
      // deploy host and Hub HTTP binds the public NIC → ECONNREFUSED.
      this.settings.http = Object.assign({}, this.settings.http, { interface: '127.0.0.1' });
      this.settings.interface = '127.0.0.1';
    }
    if (runningUnderTests && process.env.FABRIC_TEST_ALLOW_HOST_PEERS_DB !== '1') {
      this.settings.peersDb = null;
    }

    // Regtest runs in one autonomous mode: managed local bitcoind, unless setup chose external.
    const inputBitcoin = settings && settings.bitcoin ? settings.bitcoin : {};
    const rpcportProvided = Object.prototype.hasOwnProperty.call(inputBitcoin, 'rpcport');
    if (this.settings.bitcoin && this.settings.bitcoin.network === 'regtest' && this.settings.bitcoin.managed !== false) {
      this.settings.bitcoin.managed = true;
      if (!rpcportProvided) this.settings.bitcoin.rpcport = 18443;
    }
    if (this.settings.bitcoin) {
      const xpubTok = process.env.FABRIC_BITCOIN_XPUB_QUERY_TOKEN;
      if (xpubTok != null && String(xpubTok).trim()) {
        this.settings.bitcoin.xpubQueryToken = String(xpubTok).trim();
      }
      // Opt-in OP_RETURN hallmarks (short-format Fabric mark). Off by default.
      if (!this.settings.bitcoin.hallmarks || typeof this.settings.bitcoin.hallmarks !== 'object') {
        this.settings.bitcoin.hallmarks = {};
      }
      const hm = this.settings.bitcoin.hallmarks;
      if (hm.enable == null) {
        hm.enable = process.env.FABRIC_HALLMARKS === '1' || process.env.FABRIC_HALLMARKS === 'true';
      }
      if (hm.scan == null) {
        hm.scan = process.env.FABRIC_HALLMARKS_SCAN === '1' || process.env.FABRIC_HALLMARKS_SCAN === 'true'
          || !!hm.enable;
      }
    }

    // Vector Clock
    this.clock = this.settings.clock;

    // Root Key — exclusive identity (xprv > seed > mnemonic). Mixed bags
    // from settings/local.js would otherwise follow Key's mnemonic-first path
    // and diverge from playnet / FABRIC_XPRV.
    const { exclusiveOperatorKeySettings } = require('@fabric/core/types/key').Operator;
    const exclusive = exclusiveOperatorKeySettings(this.settings.key);
    if (exclusive) {
      this.settings.key = Object.assign({}, {
        passphrase: this.settings.key && this.settings.key.passphrase
      }, exclusive);
    }

    // The root only derives. The identity key signs Fabric messages and admin
    // tokens; the cosigner key is the Hub's federation / Beacon validator.
    this._rootKey = new Key(this.settings.key);
    {
      const serverKeys = hubServerKeys(this);
      this._keyNetwork = serverKeys.network;
      this._fabricKey = serverKeys.identity;
      this._cosignerKey = serverKeys.cosigner;
    }

    // Internals
    // Same network as `_fabricKey`, so the Peer identity is the Hub identity key.
    this.agent = new Peer({ ...this.settings, network: this._keyNetwork });
    this._installFabricChainSyncRequestBridge();
    /** fromPeerId → { count, windowStart } for RelayFromWebRTC rate limiting */
    this._webrtcRelayRate = new Map();
    this.chain = new Chain(this.settings);
    this.audits = new Logger(this.settings);

    // Collections
    this.actors = new Collection({ name: 'Actors' });
    this.feeds = new Collection({ name: 'Feeds '});
    this.messages = new Collection({ name: 'Messages' });
    this.objects = new Collection({ name: 'Objects' });
    this.sources = new Collection({ name: 'Sources' });

    // Fabric Setup
    this._fabric = {
      ephemera: this._fabricKey,
      token: new Token({ issuer: this._fabricKey })
    };

    // Fabric
    this.fabric = new Fabric(this.settings.fabric);
    this.bitcoin = null;
    this.lightning = null;
    this.payjoin = null;
    this.challenge = null;
    this._lightningRpcQueue = Promise.resolve();
    this._bitcoinStatusCache = { value: null, updatedAt: 0 };
    this._bitcoinCacheTTL = 15000;
    /** Dedupe concurrent scantxoutset scans by descriptor set. */
    this._bitcoinScanInflight = new Map();
    this._bitcoinTxOutSet = createSingleFlight({ ttlMs: BITCOIN_TXOUTSET_CACHE_MS });
    this._bitcoinSlowRPCInflight = 0;
    this._bitcoinBlockQueue = createSerialQueue((payload) => this._handleBitcoinBlockUpdate(payload), {
      onError: (err) => console.error('[HUB] block update failed:', err && err.message ? err.message : err)
    });
    /** Dedupe Activity stream + P2P BitcoinBlock gossip when the same tip is signaled more than once. */
    this._lastBitcoinBlockActivityTip = null;
    /** Bounded recent BitcoinBlock tips so P2P ingest does not scan the full message log. */
    this._bitcoinBlockTips = new Set();
    /** Per-peer cooldown for requesting mainchain inventory over Fabric. */
    this._mainchainInventoryRequestCooldown = new Map();
    this._documentInventoryRequestCooldown = new Map();
    /** Dedupe in-flight block-sync requests by `peer|hash`. */
    this._pendingMainchainBlockSyncRequests = new Set();
    // Pending pay-to-distribute requests: documentId -> { address, amountSats, config, createdAt }
    this._distributeRequests = {};
    // Pending execution registry invoices: programDigest (64 hex) -> { address, amountSats, program, name?, createdAt }
    this._executionRegistryRequests = {};
    // Pending HTLC purchase requests: documentId -> { address, amountSats, contentHash, createdAt }
    this._purchaseRequests = {};

    // Best-effort Bitcoin service initialization. The Hub keeps running even
    // when bitcoind is offline, but exposes status/errors via the upstream API.
    if (this.settings.bitcoin && this.settings.bitcoin.enable !== false) {
      try {
        const zmqPort = Number(this.settings.bitcoin.zmqPort || 29500);
        this.bitcoin = new Bitcoin({
          ...this.settings.bitcoin,
          p2pAddNodes: this._bitcoinP2pAddNodesList(),
          p2pAddNodesAllowMainnet: !!(this.settings.bitcoin && this.settings.bitcoin.p2pAddNodesAllowMainnet),
          debug: this.settings.bitcoin.debug !== undefined ? this.settings.bitcoin.debug : !!this.settings.debug,
          key: { xprv: this._rootKey.xprv },
          // Managed: P2P listen on default network port unless `bitcoin.listen: false` (integration tests use ephemeral ports).
          // Regtest: disable DNS seeds unless extras override.
          ...(this.settings.bitcoin.managed
            ? {
              listen: this.settings.bitcoin.listen !== false,
              ...(this.settings.bitcoin.network === 'regtest'
                ? {
                    bitcoinExtraParams: ['-dnsseed=0'].concat(
                      Array.isArray(this.settings.bitcoin.bitcoinExtraParams)
                        ? this.settings.bitcoin.bitcoinExtraParams
                        : []
                    )
                  }
                : {})
            }
            : {}),
          // ZMQ for real-time block/tx notifications (bitcoind started with -zmqpubhashblock etc. on this port)
          ...(this.settings.bitcoin.managed ? { zmq: { host: '127.0.0.1', port: zmqPort } } : {})
        });
        // Managed regtest: probe only this Hub RPC port, but keep cookie-auth
        // candidates from core (an unauthenticated stub 401s an orphan bitcoind
        // and Hub then spawn-or-dies on the held datadir lock).
        if (this.settings.bitcoin.managed && this.settings.bitcoin.network === 'regtest') {
          const rpcport = Number(this.settings.bitcoin.rpcport || 18443);
          wrapBitcoinRpcProbeCandidatesForPort(this.bitcoin, rpcport);
          const timeoutMs = Math.max(5000, Number(this.settings.bitcoin.startTimeoutMs || 15000) - 2000);
          const intervalMs = 400;
          const maxDelayMs = 2000;
          const maxAttempts = Math.max(10, Math.floor(timeoutMs / intervalMs));
          const bitcoin = this.bitcoin;
          bitcoin._waitForBitcoind = async function (attempts = maxAttempts, initialDelay = intervalMs) {
            let delay = initialDelay;
            const backoff = (d) => Math.min(d * 1.5, maxDelayMs);
            const errText = (e) => {
              if (!e) return String(e);
              if (typeof e === 'object' && e.message) return e.code != null ? `[${e.code}] ${e.message}` : e.message;
              if (typeof e === 'object') return JSON.stringify(e);
              return String(e);
            };
            for (let i = 0; i < attempts; i++) {
              try {
                await this._makeRPCRequest('getblockchaininfo', []);
                return true;
              } catch (e) {
                const msg = errText(e);
                this.emit('debug', `[FABRIC:BITCOIN] RPC attempt ${i + 1}/${attempts} failed, retrying in ${delay}ms: ${msg}`);
                if (i === attempts - 1) {
                  this.emit('warning', `[FABRIC:BITCOIN] bitcoind not ready after ${attempts} attempts: ${msg}`);
                  return false;
                }
                await new Promise(r => setTimeout(r, delay));
                delay = backoff(delay);
              }
            }
            return false;
          };
        }
      } catch (err) {
        console.warn('[HUB] Bitcoin service init failed:', err && err.message ? err.message : err);
        this.bitcoin = null;
      }
    }

    this.payjoin = new PayjoinService({
      ...this.settings.payjoin,
      network: (this.settings.bitcoin && this.settings.bitcoin.network) || 'mainnet',
      hostname: (this.settings.http && this.settings.http.hostname) || 'localhost',
      httpPort: (this.settings.http && this.settings.http.port) || 8080,
      publicOrigin: (this.settings.payjoin && this.settings.payjoin.publicOrigin) || ''
    });

    this.email = null;
    if (this.settings.email && this.settings.email.enable) {
      this.email = new EmailService({
        name: 'EmailService',
        transport: this.settings.email.transport,
        host: this.settings.email.host,
        port: this.settings.email.port,
        secure: this.settings.email.secure,
        requireTLS: this.settings.email.requireTLS,
        ignoreTLS: this.settings.email.ignoreTLS,
        auth: this.settings.email.auth,
        key: this.settings.email.key
      });
    }

    this.peering = new PeeringService({
      ...this.settings.peering
    });

    this.challenge = new ChallengeService({
      ...this.settings.challenge
    });

    this.market = new MarketService({
      ...this.settings.market
    });

    this.coinjoin = new CoinjoinService({
      ...this.settings.coinjoin,
      network: (this.settings.bitcoin && this.settings.bitcoin.network) || 'mainnet'
    });

    const federationCapSats = Number(process.env.FABRIC_FEDERATION_MAX_SATS);
    // `settings.federations` is the registry seed list; named federations use `namedFederations`.
    const namedFederationSettings = (this.settings.namedFederations && typeof this.settings.namedFederations === 'object')
      ? this.settings.namedFederations
      : {};
    this.federations = new FederationsService({
      ...namedFederationSettings,
      network: (this.settings.bitcoin && this.settings.bitcoin.network) || 'mainnet',
      allowMainnet: process.env.FABRIC_FEDERATION_MAINNET === '1' || namedFederationSettings.allowMainnet === true,
      ...(Number.isSafeInteger(federationCapSats) && federationCapSats > 0
        ? { maxDepositSats: federationCapSats, maxWithdrawalSats: federationCapSats }
        : {})
    });
    this.documentContracts = new DocumentContractsService(
      (this.settings.documents && this.settings.documents.contracts) || {}
    );
    if (this.payjoin) this.payjoin.settings.coinjoinProfile = () => {
      const coinjoin = this._getCoinjoinService();
      if (!coinjoin || !coinjoin.available) return null;
      return { path: '/services/coinjoin', maker: coinjoin.makerStatus().enabled, fidelityBonds: true };
    };

    this.distributedHttp = new FabricDistributedExecutionHTTP({
      basePath: '/services/distributed',
      getManifest: () => this._getDistributedManifestJson(),
      getEpochStatus: () => this._getDistributedEpochJson(),
      getSidechainState: () => this._getSidechainStateJson(),
      submitSidechainStatePatch: (params) => this._submitSidechainStatePatch(params),
      listPendingBeaconEpochSignatures: () => {
        if (!this.beacon || typeof this.beacon.listPendingFederationEpochRounds !== 'function') {
          return { type: 'PendingBeaconEpochSignatures', rounds: [] };
        }
        return {
          type: 'PendingBeaconEpochSignatures',
          rounds: this.beacon.listPendingFederationEpochRounds()
        };
      },
      submitBeaconEpochSignature: (params = {}) => {
        if (!this.beacon || typeof this.beacon.submitFederationEpochSignature !== 'function') {
          return Promise.resolve({ status: 'error', message: 'Beacon not available' });
        }
        return this.beacon.submitFederationEpochSignature(
          params.commitmentDigest,
          params.pubkey,
          params.signature || params.signatureHex
        );
      },
      getSidechainJournal: (req) => {
        const q = (req && req.query) || {};
        return this._getSidechainJournalJson({
          limit: q.limit,
          includePatches: q.includePatches === '1' || q.includePatches === 'true'
        });
      },
      getSidechainSnapshots: (req) => {
        const q = (req && req.query) || {};
        return this._getSidechainSnapshotsJson({
          limit: q.limit,
          includeContent: q.includeContent === '1' || q.includeContent === 'true'
        });
      }
    });

    this.beacon = new Beacon({
      name: 'HUB:BEACON',
      debug: !!this.settings.debug,
      interval: Number(this.settings.beacon && this.settings.beacon.interval ? this.settings.beacon.interval : 600000),
      regtest: true,
      key: this._cosignerKey
        ? { xprv: this._cosignerKey.xprv, xpub: this._cosignerKey.xpub }
        : {}
    });

    // File Uploads
    // TODO: check for vulnerabilities, easy setup
    // this.uploader = new multer({ dest: this.settings.files.path });

    // Internals
    this.agents = {};
    this.healths = {};
    this._operatorHealthSamples = [];
    this._operatorCpuSample = null;
    this._workQueueStrategy = 'highest_value_first';
    this.services = {};
    this.sources = {};
    this.workers = [];
    this.worker = null;
    this._workQueue = [];
    this._workQueueById = new Set();
    this._workQueueBusy = false;
    this._workQueueTimer = null;
    /** @type {?NodeJS.Timeout} */
    this._heapTelemetryTimer = null;
    /** UTF-8 byte length of last `commit()` STATE body (telemetry; avoids re-stringify). */
    this._lastStateWriteBytes = null;
    this._stopPromise = null;
    /** Inventory L1 HTLC settlement state (seller-side). */
    /** @type {Map<string, Object>} */
    this._inventoryHtlcById = new Map();
    /** Taproot crowdfunding campaigns (persisted under bitcoin/crowdfunding.json). */
    /** @type {Map<string, Object>} */
    this._crowdfundingCampaigns = new Map();
    this._crowdfundingLoaded = false;
    /** Previous signed AMP `Message.id` for `_appendFabricMessage` (D-020). */
    this._outboundMessageTip = null;
    this.changes = new Logger({
      name: 'hub.fabric.pub',
      path: path.join(hubStoreRoot(), 'stores')
    });

    // Pipeline Datasources
    this.datasources = {
      bitcoin: { name: 'Bitcoin' }
    };

    // Fabric
    this.contract = new Contract({
      state: this.settings.state,
      key: this._fabricKey ? { xprv: this._fabricKey.xprv } : {}
    });

    // Storage and Network
    this.fs = new Filesystem({ ...this.settings.fs, key: this._fabricKey ? { xprv: this._fabricKey.xprv } : undefined });
    installFilesystemPublishHeapGuard(this.fs);
    // Setup must read persisted `STATE` from disk via `SetupService._loadStateContent`, not only the in-memory
    // `settings.state` template. Otherwise `getSetupStatus()` runs before `start()` merges disk (`needsSetup` stays
    // true on early GET /settings / desktop reload). Passing `state: null` forces filesystem reads.
    this.setup = new SetupService({ fs: this.fs, key: this._fabricKey, state: null });
    /** Sidechain document + logical clock; see @fabric/core/functions/sidechainState */
    this._sidechainState = sidechainState.loadState(this.fs);
    /** Serialize patch submits + reorg rewind (linearize statechain mutations). */
    this._sidechainSerialize = sidechainState.createSerializeQueue();
    /** Serialize beacon reorg handling so sidechain rewind completes before downstream refresh. */
    this._beaconReorgChain = Promise.resolve();

    // Register Hub UI handles before SPA.define checks the HTTP catalog.
    require('../components/library');

    // HTTP Server
    /** Names (besides IP literals and localhost) this Hub answers to directly on loopback; see hubHttpLocalTrust. */
    this._loopbackAllowedHosts = allowedHostsFromSettings(this.settings);
    const devInlineIdentity = ['1', 'true', 'force'].includes(String(process.env.FABRIC_DEV_PUSH_BROWSER_IDENTITY || ''));
    const contentSecurityPolicy = String(process.env.FABRIC_HUB_CSP || '').trim() === '0'
      ? ''
      : buildContentSecurityPolicy({ allowInlineScripts: devInlineIdentity });
    this.http = new HTTPServer({
      name: 'hub.fabric.pub',
      path: hubAssetsDir(),
      // Fomantic **Fabric** theme: built in `@fabric/http` and served from its `assets/` (second static root).
      // Use `npm run link:fabric` so `node_modules/@fabric/http` is your local clone; `npm run build:semantic` there
      // when you change the theme. Keep Hub `assets/` free of duplicate `semantic*.css`
      // / `themes/` or they would shadow the package.
      hostname: this.settings.http.hostname,
      interface: this.settings.http.interface,
      host: this.settings.http.interface || this.settings.http.host,
      port: this.settings.http.port,
      // Serve assets/index.html for client-side routes (React Router) on refresh; see @fabric/http _maybeServeSpaShell.
      spaFallback: this.settings.http && this.settings.http.spaFallback !== false,
      // CreateDocument base64 can approach MAX_DOCUMENT_BYTES (8 MiB) → ~11 MiB JSON.
      jsonBodyLimit: (this.settings.http && this.settings.http.jsonBodyLimit) ||
        process.env.FABRIC_HTTP_JSON_LIMIT ||
        '12mb',
      websocket: Object.assign({}, this.settings.websocket || {}, {
        verifyOrigin: createWebSocketOriginCheck({
          allowedHosts: this._loopbackAllowedHosts,
          allowedOrigins: webSocketOriginsFromEnv(),
          passportExtensionIds: passportExtensionIds(this)
        })
      }),
      middlewares: {
        loopbackHostGuard: createLoopbackHostGuard({ allowedHosts: this._loopbackAllowedHosts }),
        securityHeaders: (req, res, next) => {
          res.setHeader('X-Frame-Options', 'SAMEORIGIN');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
          if (contentSecurityPolicy) res.setHeader('Content-Security-Policy', contentSecurityPolicy);
          next();
        },
        // BIP78 payjoin clients POST PSBT as text/plain (body-parser json ignores them).
        textPlain: require('body-parser').text({ type: 'text/plain', limit: '2mb' })
      },
      // TODO: use Fabric Resources; routes and components will be defined there
      resources: {
        Contract: {
          route: '/contracts',
          type: Entity,
          components: {
            list: 'ContractHome',
            view: 'ContractView'
          }
        },
        Document: {
          route: '/documents',
          type: Entity,
          components: {
            list: 'DocumentHome',
            view: 'DocumentView'
          }
        },
        Peer: {
          route: '/peers',
          type: Entity,
          components: {
            list: 'HubInterface',
            view: 'HubInterface'
          }
        },
        Index: {
          route: '/',
          type: Entity,
          components: {
            list: 'HubInterface',
            view: 'HubInterface'
          }
        },
        Session: {
          route: '/sessions',
          type: Entity,
          components: {
            list: 'HubInterface',
            view: 'HubInterface'
          }
        },
        Settings: {
          route: '/settings',
          type: Entity,
          components: {
            list: 'HubInterface',
            view: 'HubInterface'
          }
        },
        Service: {
          route: '/services',
          type: Entity,
          components: {
            list: 'HubInterface',
            view: 'HubInterface'
          }
        }
      },
      routes: this.settings.routes,
      sessions: false,
      ...((this.settings.http && this.settings.http.payments)
        ? { payments: this.settings.http.payments }
        : {})
    });
    // Registered before `http.start()` adds its stack, so it runs ahead of the static roots.
    this.http.express.use(createBrowserSecretsGuard({
      configPath: path.join(hubAssetsDir(), 'config.local.js'),
      inlineIdentity: devInlineIdentity,
      allowedHosts: this._loopbackAllowedHosts
    }));
    this._wireHttpOptionsContract();

    // State
    this._state = {
      clock: this.settings.clock,
      actors: {},
      agents: {},
      audits: {},
      epochs: [],
      messages: {},
      objects: {},
      content: this.settings.state,
      contracts: [],
      documents: {},
      status: 'PAUSED'
    };

    this.buffers = {};

    this._applyTestLoopbackBinds();

    return this;
  }

  /**
   * Mocha / NODE_ENV=test: Peer constructor re-applies FABRIC_INTERFACE from the
   * process environment (core `resolveFabricPeerInterface`). Force loopback so
   * deploy-host env cannot steal test sockets.
   * @returns {void}
   */
  _applyTestLoopbackBinds () {
    const runningUnderMocha = Array.isArray(process.argv) && process.argv.some((arg) => /mocha/i.test(String(arg)));
    const runningUnderTests = process.env.NODE_ENV === 'test' || runningUnderMocha;
    if (!runningUnderTests || process.env.FABRIC_TEST_ALLOW_HOST_HTTP_BIND === '1') return;
    this.settings.http = Object.assign({}, this.settings.http || {}, { interface: '127.0.0.1' });
    this.settings.interface = '127.0.0.1';
    if (this.agent && this.agent.settings) this.agent.settings.interface = '127.0.0.1';
    if (this.http && this.http.settings) {
      this.http.settings.interface = '127.0.0.1';
      this.http.settings.host = '127.0.0.1';
    }
  }

  /**
   * Validate document/file buffer size. Returns error object or null if valid.
   * @param {Buffer|Uint8Array} buf
   * @returns {{ status: 'error', message: string }|null}
   */
  _validateDocumentSize (buf) {
    if (!buf || buf.length > MAX_DOCUMENT_BYTES) {
      return { status: 'error', message: `document too large (max ${MAX_DOCUMENT_BYTES} bytes)` };
    }
    return null;
  }

  /**
   * Whether `documents/` still has room for `bytes` more under the operator's
   * `DISK_ALLOCATION_MB` (no setting = no limit). The directory is measured at
   * most once a minute; each admitted write is added to the total meanwhile.
   * @param {number} bytes - raw document bytes (stored as base64 JSON)
   * @returns {boolean}
   */
  _documentStoreHasRoom (bytes) {
    const mb = Number(this.setup && typeof this.setup.getSetting === 'function' ? this.setup.getSetting('DISK_ALLOCATION_MB') : 0);
    if (!(mb > 0)) return true;
    const now = Date.now();
    if (!this._documentBytes || now - this._documentBytes.at > 60 * 1000) {
      let used = 0;
      if (this.fs && typeof this.fs.path === 'string') {
        const dir = path.join(this.fs.path, 'documents');
        let names = [];
        try {
          names = fs.readdirSync(dir);
        } catch (_) { /* no documents yet */ }
        for (const name of names) {
          try {
            used += fs.statSync(path.join(dir, path.basename(String(name)))).size;
          } catch (_) { /* removed meanwhile */ }
        }
      }
      this._documentBytes = { at: now, used };
    }
    const needed = Math.ceil(Number(bytes) * 4 / 3) + 1024;
    if (this._documentBytes.used + needed > mb * 1024 * 1024) return false;
    this._documentBytes.used += needed;
    return true;
  }

  /**
   * Normalize and validate an incoming peer address or id-style input.
   * Returns `{ idOrAddress, address }` where `address` may be `null` if
   * resolution is deferred to the Peer implementation.
   */
  _normalizePeerInput (input) {
    if (!input) return { idOrAddress: null, address: null };
    const idOrAddress = (typeof input === 'object')
      ? (input.address || input.id || null)
      : String(input);

    if (!idOrAddress || typeof idOrAddress !== 'string') {
      return { idOrAddress: null, address: null };
    }

    if (idOrAddress.length > MAX_ADDRESS_LENGTH) {
      return { idOrAddress: null, address: null };
    }

    return { idOrAddress, address: null };
  }

  /**
   * Best-effort conversion to a concrete `host:port` address, falling back
   * to the original value when the agent does not expose a resolver.
   */
  _resolvePeerAddress (idOrAddress) {
    if (!idOrAddress) return null;
    const value = (typeof idOrAddress === 'object')
      ? (idOrAddress.address || idOrAddress.id || null)
      : String(idOrAddress);

    if (!value || value.length > MAX_ADDRESS_LENGTH) return null;

    if (typeof this.agent._resolveToAddress === 'function') {
      return this.agent._resolveToAddress(value);
    }

    return value;
  }

  /**
   * True when the Fabric session at `connectionAddress` belongs to `fabricPeerId`
   * (so P2P_FILE_SEND can use that connection for inventory HTLC phase 2).
   * Relay hops do not satisfy this — use `requesterFabricId` + direct peering instead.
   */
  _originConnectionIsFabricPeer (connectionAddress, fabricPeerId) {
    if (!connectionAddress || !fabricPeerId) return false;
    const want = String(fabricPeerId);
    if (this.agent._addressToId && String(this.agent._addressToId[connectionAddress]) === want) return true;
    const p = this.agent.peers && this.agent.peers[connectionAddress];
    if (p && String(p.id) === want) return true;
    return false;
  }

  /**
   * Connect to a peer via the underlying Peer implementation, enforcing
   * basic input validation and normalization.
   */
  _connectPeer (input) {
    const { idOrAddress } = this._normalizePeerInput(input);
    if (!idOrAddress) {
      throw new Error('invalid peer address');
    }

    const base = idOrAddress.includes(':') ? idOrAddress : `${idOrAddress}:7777`;
    if (!PEER_ADDRESS_RE.test(base)) {
      throw new Error('invalid peer address format');
    }

    if (typeof this.agent._connect === 'function') {
      this.agent._connect(base);
      return base;
    }

    if (typeof this.agent.connectTo === 'function') {
      this.agent.connectTo(base);
      return base;
    }

    throw new Error('peer connect method unavailable');
  }

  /**
   * `host:port` for each `settings.peers` and `settings.redialPeers` entry (pubkey pin dropped).
   * @returns {string[]}
   */
  _configuredRedialAddresses () {
    const entries = [].concat(
      Array.isArray(this.settings.peers) ? this.settings.peers : [],
      Array.isArray(this.settings.redialPeers) ? this.settings.redialPeers : []
    );
    const out = [];
    for (const entry of entries) {
      const raw = String(entry || '').replace(/^[^@]+@/, '').trim().toLowerCase();
      if (!raw) continue;
      const address = /:\d+$/.test(raw) ? raw : `${raw}:7777`;
      if (!out.includes(address)) out.push(address);
    }
    return out;
  }

  /**
   * Resolve the hostnames among the redial addresses, so a session core keyed by IP
   * counts as connected. Each name is looked up again after `PEER_HOST_LOOKUP_TTL_MS`.
   * @returns {Promise<void>}
   */
  async _refreshPeerHostAddresses () {
    if (!this._peerHostAddresses) this._peerHostAddresses = new Map();
    const now = Date.now();
    await Promise.all(this._configuredRedialAddresses().map(async (address) => {
      const host = address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      if (net.isIP(host)) return;
      const cached = this._peerHostAddresses.get(host);
      if (cached && now - cached.at < PEER_HOST_LOOKUP_TTL_MS) return;
      try {
        const found = await dns.lookup(host, { all: true });
        this._peerHostAddresses.set(host, { at: now, ips: found.map((a) => a.address) });
      } catch (_) {
        // Keep what we had; an unresolvable name is simply dialed (and fails) as before.
        if (cached) cached.at = now;
      }
    }));
  }

  /**
   * Dial each configured `settings.peers` and `settings.redialPeers` entry that is
   * neither connected nor being dialed. Core dials `peers` once at start and never
   * again, so a failed first dial (or a dropped session) would otherwise last until
   * restart. `redialPeers` are never dialed at boot, only here.
   * @returns {string[]} addresses dialed
   */
  _redialConfiguredPeers () {
    if (!this.agent || typeof this.agent._connect !== 'function') return [];
    const connections = this.agent.connections || {};
    const dialing = this.agent._outboundDialTargets;
    const live = (a) => !!(connections[a] || (dialing && dialing.has(a)));
    const dialed = [];
    for (const address of this._configuredRedialAddresses()) {
      if (live(address)) continue;
      const port = address.slice(address.lastIndexOf(':') + 1);
      const host = address.slice(0, address.lastIndexOf(':')).replace(/^\[|\]$/g, '');
      const resolved = this._peerHostAddresses && this._peerHostAddresses.get(host);
      if (resolved && resolved.ips.some((ip) => live(`${ip}:${port}`) || live(`[${ip}]:${port}`))) continue;
      try {
        this._connectPeer(address);
        dialed.push(address);
      } catch (_) {}
    }
    return dialed;
  }

  /**
   * Disconnect from a peer by id or address.
   */
  _disconnectPeer (input) {
    const address = this._resolvePeerAddress(input);
    if (!address) return false;

    if (typeof this.agent._disconnect === 'function') {
      return !!this.agent._disconnect(address);
    }

    if (typeof this.agent.disconnectFrom === 'function') {
      this.agent.disconnectFrom(address);
      return true;
    }

    return false;
  }

  /**
   * Low-level send of a Message vector to a specific peer connection.
   * Vector is `[type, JSON.stringify(payload)]`.
   */
  _sendVectorToPeer (addressInput, vector) {
    this._sendMessageToPeer(addressInput, Message.fromVector(vector));
  }

  /**
   * Sign a built Message with the agent key and write it to one peer connection.
   * @param {string} addressInput
   * @param {Message} msg
   */
  _sendMessageToPeer (addressInput, msg) {
    const address = this._resolvePeerAddress(addressInput);
    if (!address) throw new Error('peer not connected');
    const sock = this.agent && this.agent.connections && this.agent.connections[address];
    if (!sock || typeof sock._writeFabric !== 'function') {
      throw new Error('peer not connected');
    }
    msg.signWithKey(this.agent.key);
    sock._writeFabric(msg.toBuffer());
  }

  /**
   * Send a JSON envelope to a peer. Document inventory request/response types use
   * first-class `P2P_INVENTORY_REQUEST` / `P2P_INVENTORY_RESPONSE` AMP opcodes —
   * Core Peer drops those types when they arrive on GenericMessage.
   * Other envelopes still use GenericMessage so `_handleGenericMessage` runs.
   * @param {string} addressInput
   * @param {object|string} envelope Parsed object or JSON string (must include `type` when object).
   */
  _sendGenericFabricEnvelopeToPeer (addressInput, envelope) {
    const address = this._resolvePeerAddress(addressInput);
    if (!address) throw new Error('peer not connected');
    const sock = this.agent && this.agent.connections && this.agent.connections[address];
    if (!sock || typeof sock._writeFabric !== 'function') {
      throw new Error('peer not connected');
    }
    let parsed = envelope;
    if (typeof envelope === 'string') {
      try { parsed = JSON.parse(envelope); } catch (_) { parsed = null; }
    }
    const jsonType = parsed && typeof parsed === 'object' ? parsed.type : null;
    const wireType = firstClassInventoryWireType(jsonType) || 'GenericMessage';
    // Inventory opcodes have keyed field layouts (every key kept); others stay JSON.
    const msg = (wireType !== 'GenericMessage' && parsed && typeof parsed === 'object')
      ? Message.fromLegacyBody(wireType, parsed).signWithKey(this.agent.key)
      : Message.fromVector([wireType, typeof envelope === 'string' ? envelope : JSON.stringify(envelope)]).signWithKey(this.agent.key);
    sock._writeFabric(msg.toBuffer());
  }

  /**
   * When a Fabric TCP session opens to an address listed in {@link settings.peers} (or
   * `FABRIC_FABRIC_RESYNC_PEERS`), send {@link ChainSyncRequest} so the peer can push catalog
   * inventory and replay `BitcoinBlock` Fabric log rows. Bitcoin Core chain length still follows
   * bitcoind P2P (`addnode`), not this path.
   * Disable: `FABRIC_DISABLE_FABRIC_SEED_RESYNC=1`.
   */
  _maybeRequestFabricSeedResync (ev) {
    if (process.env.FABRIC_DISABLE_FABRIC_SEED_RESYNC === '1' ||
        process.env.FABRIC_DISABLE_FABRIC_SEED_RESYNC === 'true') {
      return;
    }
    if (!this.agent || !ev) return;
    const addr = ev.address || ev.id;
    if (!addr || typeof addr !== 'string' || !this.agent.connections[addr]) return;

    const seeds = new Set();
    const peers = Array.isArray(this.settings.peers) ? this.settings.peers : [];
    for (const p of peers) {
      if (typeof p === 'string' && p.trim()) seeds.add(p.trim().toLowerCase());
    }
    const extra = String(process.env.FABRIC_FABRIC_RESYNC_PEERS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const p of extra) seeds.add(p.toLowerCase());
    if (!seeds.size) return;

    const key = addr.trim().toLowerCase();
    if (!seeds.has(key)) return;

    if (!this._fabricSeedResyncCooldown) this._fabricSeedResyncCooldown = new Map();
    const now = Date.now();
    const last = this._fabricSeedResyncCooldown.get(key) || 0;
    if (now - last < 30000) return;
    this._fabricSeedResyncCooldown.set(key, now);

    const myId = this.agent.identity && this.agent.identity.id ? String(this.agent.identity.id) : '';
    const body = {
      v: 1,
      reason: 'hub-auto-seed-fabric-resync',
      requester: myId,
      at: new Date().toISOString()
    };
    try {
      this._sendMessageToPeer(addr, Message.fromLegacyBody('ChainSyncRequest', body));
      if (this.settings.debug) {
        console.debug('[HUB] ChainSyncRequest → seed peer', addr);
      }
    } catch (err) {
      console.error('[HUB] auto Fabric seed resync failed:', err && err.message ? err.message : err);
    }
  }

  /**
   * `@fabric/core` Peer treats wire `ChainSyncRequest` as unhandled (default switch branch), so
   * `chainSyncRequest` never fires. Peek the type opcode and emit so {@link _fabricPeerResyncRespondToRequest} runs.
   */
  _installFabricChainSyncRequestBridge () {
    const agent = this.agent;
    if (!agent || typeof agent._handleFabricMessage !== 'function') return;
    const orig = agent._handleFabricMessage.bind(agent);
    agent._handleFabricMessage = (buffer, origin, socket) => {
      try {
        if (Buffer.isBuffer(buffer) && buffer.length >= HEADER_SIZE) {
          const typeCode = buffer.readUInt32BE(72);
          if (typeCode === P2P_CHAIN_SYNC_REQUEST) {
            // Field body (Peers send no JSON ChainSyncRequest); legacy JSON still parses.
            let object = {};
            try {
              const parsed = buffer.length > HEADER_SIZE ? Message.tryParseLegacyBody(Message.fromBuffer(buffer)) : null;
              object = parsed && parsed.ok && parsed.value ? parsed.value : {};
            } catch (_) {
              object = {};
            }
            agent.emit('chainSyncRequest', {
              origin: origin || {},
              object,
              socket: socket || null
            });
          }
        }
      } catch (_) { /* non-fatal */ }
      return orig(buffer, origin, socket);
    };
  }

  _getCollectionMap (name) {
    this._state.content = this._state.content || {};
    this._state.content.collections = this._state.content.collections || {};
    if (name === 'messages') {
      this._ensureResourceCollections();
      return this._state.content.collections.messages;
    }
    const current = this._state.content.collections[name];
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      this._state.content.collections[name] = {};
    }
    return this._state.content.collections[name];
  }

  _getCollection (collectionName, entityName) {
    return new Collection({
      name: entityName,
      data: this._getCollectionMap(collectionName)
    });
  }

  _ensureResourceCollections () {
    this._state.content = this._state.content || {};
    this._state.content.collections = this._state.content.collections || {};
    const required = new Set(['documents', 'contracts', documentInventoryMarket.COLLECTION]);

    try {
      const resources = this.http && this.http.settings && this.http.settings.resources
        ? Object.values(this.http.settings.resources)
        : [];
      for (const resource of resources) {
        if (!resource || !resource.route) continue;
        const key = String(resource.route).replace(/^\/+/, '').split('/')[0];
        if (key) required.add(key);
      }
    } catch (err) {}

    for (const name of required) {
      this._getCollectionMap(name);
    }

    // Chain holds tree, genesis, roots (per Fabric). Messages stored at top level in collections.
    this._state.content.chain = this._state.content.chain || {};
    if (!this._state.content.collections.messages || typeof this._state.content.collections.messages !== 'object') {
      this._state.content.collections.messages = this._state.content.collections.messages || {};
    }

    // Backward-compatible alias while moving to collections-first storage.
    this._state.content.contracts = this._state.content.collections.contracts;

    // Remove people (not needed per Fabric).
    if (this._state.content.collections.people !== undefined) delete this._state.content.collections.people;
    if (this._state.content.counts && this._state.content.counts.people !== undefined) delete this._state.content.counts.people;
  }

  _normalizeDocumentId (idRef) {
    const token = idRef != null ? String(idRef) : '';
    if (!token) return token;
    const id = token.replace(/^documents\//, '');
    // Ids become `documents/<id>.json` paths; anything else could leave that directory.
    return SAFE_DOCUMENT_ID.test(id) ? id : '';
  }

  _getFabricMessages () {
    return Object.values(this._getCollectionMap('messages'))
      .filter((item) => item && typeof item === 'object')
      .sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  }

  /**
   * Cap in-memory Activity + Fabric message maps. Durable rows stay on disk
   * under `messages/*.json`.
   * @returns {void}
   */
  _capHeapCollections () {
    const collections = this._state && this._state.content && this._state.content.collections;
    if (collections && collections.messages && typeof collections.messages === 'object') {
      collections.messages = hubHeapBounds.capMapKeepHighestSeq(
        collections.messages,
        hubHeapBounds.MAX_FABRIC_MESSAGE_LOG
      );
    }
    if (this._state && this._state.messages && typeof this._state.messages === 'object') {
      this._state.messages = hubHeapBounds.capMapKeepNewest(
        this._state.messages,
        hubHeapBounds.MAX_ACTIVITY_MESSAGES,
        hubHeapBounds.activityTime
      );
    }
    if (this._state && this._state.content && this._state.content.chain) {
      const ids = this._getFabricMessages().map((e) => e.id).filter(Boolean);
      this._state.content.chain.messages = ids;
      if (this._state.content.chain.tree && typeof this._state.content.chain.tree === 'object') {
        this._state.content.chain.tree.leaves = ids.length;
      }
    }
  }

  /**
   * @param {string} tip 64-hex block hash
   * @returns {void}
   */
  _rememberBitcoinBlockTip (tip) {
    const hex = String(tip || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex)) return;
    if (!this._bitcoinBlockTips) this._bitcoinBlockTips = new Set();
    this._bitcoinBlockTips.add(hex);
    const max = hubHeapBounds.MAX_BITCOIN_BLOCK_TIPS;
    while (this._bitcoinBlockTips.size > max) {
      const oldest = this._bitcoinBlockTips.values().next().value;
      this._bitcoinBlockTips.delete(oldest);
    }
  }

  /**
   * @returns {void}
   */
  _hydrateBitcoinBlockTipsFromLog () {
    const msgs = this._getFabricMessages();
    for (const m of msgs) {
      if (m && m.type === 'BitcoinBlock' && m.payload && m.payload.tip) {
        this._rememberBitcoinBlockTip(m.payload.tip);
      }
    }
  }

  /**
   * Load the newest `messages/*.json` files when STATE restore skipped the log.
   * @returns {number} rows loaded
   */
  _loadRecentFabricMessagesFromDisk () {
    if (!this.fs || typeof this.fs.path !== 'string') return 0;
    const dir = path.join(this.fs.path, 'messages');
    if (!fs.existsSync(dir)) return 0;
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => String(n).endsWith('.json')).sort();
    } catch (_) {
      return 0;
    }
    const slice = names.slice(-hubHeapBounds.MAX_FABRIC_MESSAGE_LOG);
    const map = this._getCollectionMap('messages');
    let loaded = 0;
    for (const name of slice) {
      const base = path.basename(String(name));
      if (base !== String(name) || !/^[0-9A-Za-z._-]+\.json$/.test(base)) continue;
      try {
        // Hub message log is a local directory; `base` is basename-only.
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        const raw = fs.readFileSync(path.join(dir, base), 'utf8');
        const entry = JSON.parse(raw);
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !entry.id) continue;
        const id = String(entry.id);
        if (!id || id === '__proto__' || id === 'prototype' || id === 'constructor') continue;
        Object.assign(map, Object.fromEntries([[id, entry]]));
        loaded++;
        if (entry.seq != null) {
          this._state.content.counts = this._state.content.counts || {};
          const seq = Number(entry.seq);
          if (Number.isFinite(seq) && seq > Number(this._state.content.counts.messages || 0)) {
            this._state.content.counts.messages = seq;
          }
        }
        if (entry.type === 'BitcoinBlock' && entry.payload && entry.payload.tip) {
          this._rememberBitcoinBlockTip(entry.payload.tip);
        }
      } catch (_) { /* skip unreadable row */ }
    }
    return loaded;
  }

  /**
   * Local document rows for {@link INVENTORY_RESPONSE} / Fabric resync (no HTLC enrichment):
   * published documents whose blob this Hub holds.
   * @returns {object[]}
   */
  _collectLocalDocumentInventoryItems () {
    const docs = this._state.documents || {};
    const collections = (this._state.content && this._state.content.collections && this._state.content.collections.documents) || {};
    return Object.values(docs).map((meta) => {
      if (!meta || !meta.id) return null;
      const id = meta.id;
      const c = collections[id];
      const published = !!(c && c.published);
      // Any peer may ask; an unpublished file (private, bought, or unlisted) is nobody's business.
      if (!published) return null;
      const purchasePriceSats = c && Number(c.purchasePriceSats) > 0
        ? Math.round(Number(c.purchasePriceSats))
        : undefined;
      const bitcoinHeightRaw = (c && c.bitcoinHeight != null) ? c.bitcoinHeight : meta.bitcoinHeight;
      const bitcoinHeight = bitcoinHeightRaw != null && Number.isFinite(Number(bitcoinHeightRaw))
        ? Math.round(Number(bitcoinHeightRaw))
        : undefined;
      const bitcoinBlockHash = (c && c.bitcoinBlockHash) || meta.bitcoinBlockHash;
      const bitcoinTxid = (c && c.bitcoinTxid) || meta.bitcoinTxid;
      const contract = this.documentContracts ? this.documentContracts.contractFor(id) : null;
      return {
        id,
        sha256: meta.sha256 || id,
        name: meta.name,
        mime: meta.mime || 'application/octet-stream',
        size: meta.size,
        created: meta.created,
        published,
        ...(contract ? { contractId: contract.contractId, revision: contract.revision } : {}),
        ...(purchasePriceSats ? { purchasePriceSats } : {}),
        ...(bitcoinHeight != null ? { bitcoinHeight } : {}),
        ...(bitcoinBlockHash ? { bitcoinBlockHash: String(bitcoinBlockHash) } : {}),
        ...(bitcoinTxid ? { bitcoinTxid: String(bitcoinTxid) } : {})
      };
    }).filter((row) => row && this._hasLocalDocumentBlob(row.id));
  }

  /**
   * Apply published rows from a peer {@link INVENTORY_RESPONSE} after {@link ChainSyncRequest}
   * (`object.fabricResync`) so {@link ListDocuments} / catalog match the anchor hub without local `CreateDocument`.
   * Does not write `documents/<id>.json`; {@link GetDocument} still needs replication or fetch.
   * @param {object[]} items
   */
  _mergeFabricResyncInventoryItems (items) {
    if (!Array.isArray(items) || items.length === 0) return;
    this._ensureResourceCollections();
    this._state.documents = this._state.documents || {};
    this._state.content.collections.documents = this._state.content.collections.documents || {};
    const coll = this._state.content.collections.documents;
    const now = new Date().toISOString();
    for (const it of items) {
      if (!it || !it.published) continue;
      if (looksLikeBulkSecurityAdvisory(it)) {
        console.warn('[HUB] Dropping bulk security-advisory resync item:', it && (it.name || it.id));
        continue;
      }
      const id = this._normalizeDocumentId(it.id);
      if (!id) continue;
      const existed = !!coll[id];
      // A copy held here keeps this Hub's own listing (a resold copy keeps its own price).
      if (existed && this._hasLocalDocumentBlob(id)) continue;
      const pubVal = typeof it.published === 'string' ? it.published : now;
      if (!this._state.documents[id]) {
        this._state.documents[id] = {
          id,
          sha256: it.sha256 || id,
          name: it.name || 'document',
          mime: it.mime || 'application/octet-stream',
          size: it.size != null ? Number(it.size) : 0,
          created: it.created || now,
          lineage: it.lineage || id,
          parent: it.parent != null ? it.parent : null,
          revision: it.revision != null ? Number(it.revision) : 1,
          edited: it.edited || it.created || now,
          ...(it.bitcoinHeight != null && Number.isFinite(Number(it.bitcoinHeight))
            ? { bitcoinHeight: Math.round(Number(it.bitcoinHeight)) }
            : {}),
          ...(it.bitcoinBlockHash ? { bitcoinBlockHash: String(it.bitcoinBlockHash) } : {}),
          ...(it.bitcoinTxid ? { bitcoinTxid: String(it.bitcoinTxid) } : {})
        };
      }
      const loc = this._state.documents[id];
      coll[id] = {
        id,
        document: id,
        name: it.name || loc.name,
        mime: it.mime || loc.mime,
        size: it.size != null ? Number(it.size) : loc.size,
        sha256: it.sha256 || id,
        created: it.created || loc.created,
        lineage: it.lineage || loc.lineage || id,
        parent: it.parent != null ? it.parent : loc.parent,
        revision: it.revision != null ? Number(it.revision) : loc.revision,
        edited: it.edited || it.created || loc.edited || now,
        published: pubVal,
        ...(Number.isFinite(Number(it.purchasePriceSats)) && Number(it.purchasePriceSats) > 0
          ? { purchasePriceSats: Math.round(Number(it.purchasePriceSats)) }
          : {}),
        ...(it.bitcoinHeight != null && Number.isFinite(Number(it.bitcoinHeight))
          ? { bitcoinHeight: Math.round(Number(it.bitcoinHeight)) }
          : {}),
        ...(it.bitcoinBlockHash ? { bitcoinBlockHash: String(it.bitcoinBlockHash) } : {}),
        ...(it.bitcoinTxid ? { bitcoinTxid: String(it.bitcoinTxid) } : {})
      };
      if (!existed) {
        this._state.content.counts = this._state.content.counts || {};
        this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
      }
    }
    this._refreshChainState('fabric-resync-inventory');
    this.commit();
  }

  /**
   * Optional Document Market policy (`documents.market` / `FABRIC_DOCUMENT_MARKET_*`).
   * @returns {Object}
   */
  _documentMarketPolicy () {
    return documentInventoryMarket.normalizeMarketPolicy(this.settings);
  }

  /**
   * Confirmations a sale's payment needs before the document is handed over
   * (`documents.minPaymentConfirmations`). An unconfirmed payment can be replaced.
   * @returns {number}
   */
  _documentMinPaymentConfirmations () {
    const raw = this.settings && this.settings.documents ? this.settings.documents.minPaymentConfirmations : undefined;
    const n = Number(raw);
    return raw != null && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 1;
  }

  /**
   * A purchase claim whose payment is still short of the confirmations a sale needs.
   * @param {{ confirmations: number }} paid result of `_l1PaymentVerificationDetail`
   * @returns {Object|null} the pending result, or null once the payment may be redeemed
   */
  _purchaseClaimPending (paid, documentId, txid) {
    const required = this._documentMinPaymentConfirmations();
    const confirmations = Number(paid && paid.confirmations) || 0;
    if (confirmations >= required) return null;
    return {
      status: 'pending',
      message: `Payment seen; the document opens after ${required} confirmation${required === 1 ? '' : 's'}.`,
      confirmations,
      required,
      documentId,
      txid,
      retryWithSameTxid: true
    };
  }

  _documentOffersMap () {
    this._ensureResourceCollections();
    return this._getCollectionMap(documentInventoryMarket.COLLECTION);
  }

  _documentMarketSnapshot () {
    const policy = this._documentMarketPolicy();
    const offers = documentInventoryMarket.listOffers(this._documentOffersMap());
    return {
      accumulatePeerInventories: !!policy.accumulatePeerInventories,
      republishWithMarkup: !!policy.republishWithMarkup,
      markupBps: policy.markupBps,
      markupSats: policy.markupSats,
      minPriceSats: policy.minPriceSats,
      offerCount: offers.length
    };
  }

  _hasLocalDocumentBlob (documentId) {
    const id = this._normalizeDocumentId(documentId);
    if (!id || !this.fs || typeof this.fs.readFile !== 'function') return false;
    try {
      const raw = this.fs.readFile(`documents/${id}.json`);
      if (!raw) return false;
      const parsed = parseFilesystemJson(raw);
      return !!(parsed && (parsed.contentBase64 || documentContentKey.isSealedDocument(parsed)));
    } catch (_) {
      return false;
    }
  }

  /**
   * Inventory reply payloads for one request. A seller's whole catalog (with an
   * HTLC quote per priced document) outgrows one frame, so documents go out as
   * pages that share an `inventoryId`, each sized to the frame cap the requesting
   * connection advertised; an item too large for any frame is left out.
   * @param {string} kind
   * @param {object[]} items
   * @param {string} [targetId] requester Fabric id
   * @param {string} [originName] connection the request came in on
   * @returns {object[]}
   */
  _inventoryResponsePayloads (kind, items, targetId, originName) {
    const created = Date.now();
    let pages = [items];
    if (kind === 'documents' && items.length) {
      const conn = originName && this.agent && this.agent.connections ? this.agent.connections[originName] : null;
      const remoteCap = conn && Number.isInteger(conn._fabricRemoteMaxFrameBytes)
        ? conn._fabricRemoteMaxFrameBytes
        : HEADER_SIZE + MAX_MESSAGE_SIZE;
      // 512 bytes leaves room for the GenericMessage envelope around the page.
      const pageBytes = Math.max(512, Math.min(INVENTORY_RESPONSE_PAGE_BYTES, remoteCap - HEADER_SIZE - 512));
      const paged = paginateInventoryItems(items, { pageBytes });
      for (const item of paged.skipped) {
        console.warn('[HUB] Inventory item does not fit one frame; omitted:', String(item.id || item.documentId || '?').slice(0, 80));
      }
      pages = paged.pages.length ? paged.pages : [[]];
    }
    const inventoryId = pages.length > 1 ? crypto.randomBytes(8).toString('hex') : null;
    return pages.map((page, p) => ({
      type: kind === 'documents' ? FABRIC_DOCUMENT_OFFER_RESPONSE : 'INVENTORY_RESPONSE',
      actor: { id: this.agent.identity.id },
      object: {
        kind,
        items: page,
        created,
        ...(inventoryId ? { inventoryId, page: p + 1, pages: pages.length } : {})
      },
      target: targetId
    }));
  }

  /**
   * Persist a peer documents inventory snapshot when Document Market accumulate is on.
   * @param {Object} message GenericMessage / inventory response
   * @param {Object} [origin]
   * @returns {object[]}
   */
  _accumulatePeerDocumentInventory (message, origin) {
    const policy = this._documentMarketPolicy();
    if (!policy.accumulatePeerInventories) return [];
    const actorId = message && message.actor && message.actor.id ? String(message.actor.id).trim() : '';
    const myId = this.agent && this.agent.identity && this.agent.identity.id
      ? String(this.agent.identity.id).trim()
      : '';
    if (actorId && myId && actorId === myId) return [];
    const originAddr = origin && (origin.name || origin.address || origin.id)
      ? String(origin.name || origin.address || origin.id)
      : null;
    let peerAlias = null;
    try {
      const known = this.agent && this.agent.knownPeers;
      const row = (actorId && known && known[actorId]) || (originAddr && known && known[originAddr]);
      if (row && (row.alias || row.nickname)) peerAlias = String(row.alias || row.nickname);
    } catch (_) {}
    // Inbound sessions arrive from an ephemeral port: key the offers by the session's signer so a
    // reconnecting seller replaces its old offers instead of listing them twice.
    let peerPubkey = actorId;
    if (!peerPubkey && originAddr && this.agent) {
      const fabricId = this.agent._addressToId && this.agent._addressToId[originAddr];
      const registered = fabricId && this.agent._state && this.agent._state.peers && this.agent._state.peers[fabricId];
      peerPubkey = (registered && registered.publicKey) || '';
    }
    // A relayed reply names a seller the relay could forge; only a direct one keys by that seller.
    const direct = actorId && originAddr && this._originConnectionIsFabricPeer(originAddr, actorId);
    const items = documentInventoryMarket.itemsFromInventoryMessage(message);
    const body = (message && (message.object || message)) || {};
    const saved = documentInventoryMarket.replacePeerOffers(this._documentOffersMap(), {
      peerPubkey,
      ...(direct ? { peerId: actorId } : {}),
      peerAddress: originAddr,
      peerAlias
    }, items, { inventoryId: body.inventoryId });
    this.commit();
    return saved;
  }

  /**
   * Publish or raise a local listing when we hold the blob and a cheaper remote offer exists.
   * @param {string[]} [documentIds] limit to these ids; omit to scan offers against local files
   * @returns {Promise<object[]>}
   */
  async _maybeRepublishHeldDocumentsFromMarket (documentIds) {
    const policy = this._documentMarketPolicy();
    if (!policy.republishWithMarkup) return [];
    const map = this._documentOffersMap();
    const docs = this._state.documents || {};
    const coll = (this._state.content && this._state.content.collections && this._state.content.collections.documents) || {};
    let ids;
    if (Array.isArray(documentIds) && documentIds.length) {
      ids = documentIds.map((id) => this._normalizeDocumentId(id)).filter(Boolean);
    } else {
      const seen = new Set();
      for (const offer of documentInventoryMarket.listOffers(map)) {
        const id = documentInventoryMarket.normalizeDocumentId(offer && (offer.documentId || offer.sha256));
        if (id) seen.add(id);
      }
      for (const id of Object.keys(docs)) {
        if (id) seen.add(String(id).toLowerCase());
      }
      ids = Array.from(seen);
    }
    const changed = [];
    for (const id of ids) {
      const seedable = this._seedableDocument(id);
      if (!seedable && !this._hasLocalDocumentBlob(id)) continue;
      const publishedMeta = seedable ? this._seededDocumentMeta(id) : coll[id];
      const remotes = documentInventoryMarket.offersForDocument(map, id).filter((o) => o.local !== true);
      const decision = documentInventoryMarket.republishDecision({
        hasLocalFile: true,
        published: !!(publishedMeta && publishedMeta.published),
        publishedPriceSats: publishedMeta && publishedMeta.purchasePriceSats,
        remoteOffers: remotes,
        policy
      });
      if (decision.action !== 'publish' && decision.action !== 'raise') continue;
      if (Number(decision.purchasePriceSats) > 0 && this._documentSalesRefusal()) continue;
      if (seedable) {
        const seeded = this.agent.seedDocument(id, { rateSats: decision.purchasePriceSats });
        if (seeded && seeded.ok) {
          changed.push({ status: 'success', documentId: seeded.documentId, purchasePriceSats: decision.purchasePriceSats, costBasisSats: decision.costBasisSats, marketAction: decision.action, seeded: true });
        } else if (this.settings && this.settings.debug) {
          console.warn('[HUB] document market seed failed:', id, seeded && seeded.error);
        }
        continue;
      }
      try {
        const result = await this._publishHeldDocumentAtPrice(id, decision.purchasePriceSats, {
          costBasisSats: decision.costBasisSats,
          marketAction: decision.action
        });
        if (result && result.status === 'success') changed.push(result);
      } catch (err) {
        if (this.settings && this.settings.debug) {
          console.warn('[HUB] document market republish failed:', id, err && err.message ? err.message : err);
        }
      }
    }
    return changed;
  }

  /**
   * A convergent tree the agent Peer received and still holds chunk by chunk:
   * republished as the same tree (`Peer#seedDocument`), never resealed, so
   * buyers see one root and one set of chunks across every seller.
   * @param {string} id
   * @returns {boolean}
   */
  _seedableDocument (id) {
    const agent = this.agent;
    return !!(agent && typeof agent.seedableDocument === 'function' && typeof agent.seedDocument === 'function' && agent.seedableDocument(id));
  }

  /**
   * Why a priced document sale can't start here, or null when it can. The
   * current sale reveals a static content key as the HTLC preimage, so it never
   * runs on mainnet; claims, refunds and opening bought documents stay open.
   * @returns {string|null}
   */
  _documentSalesRefusal () {
    if (!FEATURE_FLAGS.DOCUMENT_PURCHASE) return 'Document purchase is disabled (FABRIC_FEATURE_DOCUMENT_PURCHASE)';
    const bitcoin = this._getBitcoinService();
    const network = (bitcoin && bitcoin.network) ||
      (this.settings && this.settings.bitcoin && this.settings.bitcoin.network) || '';
    if (/^(main|mainnet|livenet|bitcoin)$/i.test(String(network))) {
      return 'Priced document sales are not available on mainnet yet.';
    }
    return null;
  }

  /**
   * Listing state of a seeded tree, from the agent Peer's sealed catalog.
   * @param {string} id
   * @returns {{ published: boolean, purchasePriceSats: (number|null) }}
   */
  _seededDocumentMeta (id) {
    const content = (this.agent && this.agent._state && this.agent._state.content) || {};
    const published = !!(content.documentSealedBlobs && content.documentSealedBlobs[id]);
    const rate = content.documentRates && content.documentRates[id];
    return { published, purchasePriceSats: published && rate != null ? Number(rate) : null };
  }

  /**
   * Seal (if needed) and list a held document at `purchasePriceSats`.
   * @param {string} documentId
   * @param {number} purchasePriceSats
   * @param {Object} [extra]
   * @returns {Promise<Object>}
   */
  async _publishHeldDocumentAtPrice (documentId, purchasePriceSats, extra = {}) {
    const id = this._normalizeDocumentId(documentId);
    const price = Math.max(0, Math.floor(Number(purchasePriceSats) || 0));
    if (!id) return { status: 'error', message: 'id required' };
    const salesRefusal = price > 0 ? this._documentSalesRefusal() : null;
    if (salesRefusal) return { status: 'error', message: salesRefusal, documentId: id };
    const raw = this.fs && typeof this.fs.readFile === 'function' ? this.fs.readFile(`documents/${id}.json`) : null;
    if (!raw) return { status: 'error', message: 'document not found', documentId: id };
    let parsed = parseFilesystemJson(raw);
    if (price > 0) {
      const sealed = await this._sealDocumentForPricedPublish(id, parsed);
      parsed = sealed.parsed;
    }
    this._ensureResourceCollections();
    this._state.content.collections.documents = this._state.content.collections.documents || {};
    this._state.content.counts = this._state.content.counts || {};
    const exists = !!this._state.content.collections.documents[id];
    const now = new Date().toISOString();
    this._state.content.collections.documents[id] = {
      id,
      document: id,
      name: parsed.name,
      mime: parsed.mime,
      size: parsed.size,
      sha256: parsed.sha256 || id,
      created: parsed.created || now,
      lineage: parsed.lineage || parsed.id || id,
      parent: parsed.parent || null,
      revision: parsed.revision || 1,
      edited: parsed.edited || parsed.created || now,
      published: (exists && this._state.content.collections.documents[id]
        && this._state.content.collections.documents[id].published)
        ? this._state.content.collections.documents[id].published
        : now,
      ...(price > 0 ? { purchasePriceSats: price } : {}),
      ...(extra.costBasisSats != null ? { costBasisSats: extra.costBasisSats } : {}),
      ...(documentContentKey.isSealedDocument(parsed)
        ? { encryption: { scheme: parsed.encryption.scheme, contentSha256: parsed.encryption.contentSha256 } }
        : {})
    };
    if (!exists) {
      this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
      await this._appendFabricMessage('PublishDocument', {
        id,
        name: parsed.name,
        mime: parsed.mime
      });
    }
    this._refreshChainState('document-market-republish');
    this.commit();
    if (typeof this._pushNetworkStatus === 'function') this._pushNetworkStatus();
    if (typeof this.recordActivity === 'function') {
      this.recordActivity({
        type: extra.marketAction === 'raise' ? 'Update' : 'Publish',
        object: {
          type: 'Document',
          id,
          name: parsed.name,
          purchasePriceSats: price,
          costBasisSats: extra.costBasisSats,
          source: 'document-market'
        }
      });
    }
    return {
      status: 'success',
      type: 'PublishDocumentResult',
      document: this._state.content.collections.documents[id],
      ...extra
    };
  }

  /**
   * Query a connected peer for documents inventory when Document Market accumulate is on.
   * @param {string} addressInput
   * @param {string} [reason]
   * @returns {boolean}
   */
  _requestDocumentInventoryFromPeer (addressInput, reason = 'peer-open') {
    const policy = this._documentMarketPolicy();
    if (!policy.accumulatePeerInventories) return false;
    const address = this._resolvePeerAddress(addressInput);
    if (!address || !this.agent || !this.agent.connections || !this.agent.connections[address]) return false;
    const now = Date.now();
    const last = this._documentInventoryRequestCooldown.get(address) || 0;
    if (now - last < 15000) return false;
    this._documentInventoryRequestCooldown.set(address, now);
    try {
      const payload = {
        type: FABRIC_DOCUMENT_OFFER,
        actor: { id: this.agent.identity.id },
        object: {
          kind: 'documents',
          created: now,
          reason
        },
        target: String(address)
      };
      this._sendGenericFabricEnvelopeToPeer(address, payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  _refreshConnectedDocumentInventories () {
    const policy = this._documentMarketPolicy();
    if (!policy.accumulatePeerInventories) {
      return { requested: 0, peers: [], policy: this._documentMarketSnapshot() };
    }
    const open = (this.agent && this.agent.connections) || {};
    if (documentInventoryMarket.dropClosedSessionOffers(this._documentOffersMap(), (addr) => !!open[addr])) this.commit();
    const viaPeer = documentInventoryMarket.requestConnectedInventories(this.agent);
    if (viaPeer.requested > 0) {
      return { ...viaPeer, policy: this._documentMarketSnapshot() };
    }
    const peers = [];
    for (const addr of Object.keys((this.agent && this.agent.connections) || {})) {
      if (this._requestDocumentInventoryFromPeer(addr, 'refresh')) peers.push(addr);
    }
    return { requested: peers.length, peers, policy: this._documentMarketSnapshot() };
  }

  _decorateDocumentWithMarketOffers (row) {
    if (!row || !row.id) return row;
    const policy = this._documentMarketPolicy();
    if (!policy.accumulatePeerInventories) {
      return documentInventoryMarket.omitPrivateMarketFields(row);
    }
    const offers = documentInventoryMarket.offersForDocument(this._documentOffersMap(), row.id, {
      localDoc: row.local === false ? null : row,
      self: {
        peerPubkey: this.agent && this.agent.identity && this.agent.identity.id,
        peerAlias: (this.settings && this.settings.alias) || 'this node'
      }
    });
    const remotes = offers.filter((o) => o.local !== true);
    if (!remotes.length && !offers.length) {
      return documentInventoryMarket.omitPrivateMarketFields(row);
    }
    const best = documentInventoryMarket.cheapestRemotePriceSats(remotes);
    return documentInventoryMarket.omitPrivateMarketFields(Object.assign({}, row, {
      offers,
      offerCount: offers.length,
      peerCount: remotes.length,
      ...(Number.isFinite(best) ? { bestPeerPriceSats: best } : {})
    }));
  }

  /**
   * GetDocument body: local blob when held, else peer-only metadata from the offer book.
   * @param {string} idRef
   * @returns {Promise<object>}
   */
  async _getDocumentPayload (idRef, opts = {}) {
    const id = this._normalizeDocumentId(idRef && (idRef.id || idRef));
    if (!id) {
      return { type: 'GetDocumentResult', document: null, documentId: null, message: 'id required' };
    }
    try {
      const raw = this.fs && typeof this.fs.readFile === 'function'
        ? this.fs.readFile(`documents/${id}.json`)
        : null;
      if (!raw) {
        const marketPolicy = this._documentMarketPolicy();
        if (marketPolicy.accumulatePeerInventories) {
          const remotes = documentInventoryMarket.offersForDocument(this._documentOffersMap(), id)
            .filter((o) => o.local !== true);
          if (remotes.length) {
            const best = remotes[0];
            return {
              type: 'GetDocumentResult',
              document: this._decorateDocumentWithMarketOffers({
                id,
                sha256: best.sha256 || id,
                name: best.name,
                mime: best.mime,
                size: best.size,
                purchasePriceSats: best.purchasePriceSats,
                published: false,
                local: false,
                source: 'peer'
              }),
              documentId: id,
              local: false
            };
          }
        }
        return { type: 'GetDocumentResult', document: null, documentId: id, message: 'document not found' };
      }
      const parsed = parseFilesystemJson(raw);
      const collections = (this._state.content && this._state.content.collections && this._state.content.collections.documents) || {};
      const publishedMeta = collections[id];
      if (publishedMeta && publishedMeta.published && !parsed.published) {
        parsed.published = publishedMeta.published;
      }
      if (publishedMeta && publishedMeta.purchasePriceSats != null) {
        parsed.purchasePriceSats = publishedMeta.purchasePriceSats;
      }
      const contracts = (this._state.content && this._state.content.collections && this._state.content.collections.contracts) || {};
      for (const [cid, c] of Object.entries(contracts)) {
        if (c && c.document === id) {
          parsed.storageContractId = cid;
          break;
        }
      }
      // A sold document's key ends up in the seller's claim witness, so its
      // ciphertext is as good as plaintext: only the operator gets it here.
      const sealedCopy = documentContentKey.isSealedDocument(parsed) || !!parsed.htlcFileV1;
      if (sealedCopy && parsed.contentBase64 && !(opts && opts.admin)) {
        delete parsed.contentBase64;
        parsed.contentWithheld = true;
      }
      return { type: 'GetDocumentResult', document: this._decorateDocumentWithMarketOffers(parsed), documentId: id };
    } catch (err) {
      return {
        type: 'GetDocumentResult',
        document: null,
        documentId: id,
        message: err && err.message ? err.message : 'get failed'
      };
    }
  }

  /**
   * Respond to a Fabric {@link P2P_CHAIN_SYNC_REQUEST}: push document inventory, request peer inventory,
   * and replay recent `BitcoinBlock` Fabric log payloads over P2P (throttled).
   * @param {string} originConn host:port
   * @param {object} [object] parsed ChainSyncRequest JSON body
   */
  async _fabricPeerResyncRespondToRequest (originConn, object = {}) {
    const myId = this.agent && this.agent.identity && this.agent.identity.id;
    if (!myId || !originConn) return;
    const requesterFromBody = object && object.requester != null ? String(object.requester).trim() : '';
    const mapped = this.agent._addressToId && this.agent._addressToId[originConn]
      ? String(this.agent._addressToId[originConn]).trim()
      : '';
    const targetId = requesterFromBody || mapped;

    const items = this._collectLocalDocumentInventoryItems();
    // The same catalog that inventory requests already page. One frame here was
    // 59,187 bytes against the 32,976 cap, and the reconnecting peer got nothing.
    const pages = this._inventoryResponsePayloads('documents', items, targetId, originConn);
    for (const responsePayload of pages) {
      responsePayload.object.fabricResync = true;
      if (!targetId) delete responsePayload.target;
      this._sendGenericFabricEnvelopeToPeer(originConn, responsePayload);
      try {
        const wsMsg = Message.fromVector(['GenericMessage', JSON.stringify(responsePayload)]);
        if (this._fabricKey) wsMsg.signWithKey(this._fabricKey);
        if (typeof this.http.broadcast === 'function') this.http.broadcast(wsMsg);
      } catch (_) {}
    }

    const invReq = {
      type: FABRIC_DOCUMENT_OFFER,
      actor: { id: myId },
      object: { kind: 'documents', fabricResync: true }
    };
    this._sendGenericFabricEnvelopeToPeer(originConn, invReq);

    const MAX_BLOCKS = 500;
    const delayMs = 25;
    const blocks = this._getFabricMessages()
      .filter((e) => e && e.type === 'BitcoinBlock' && e.payload && typeof e.payload === 'object')
      .slice(-MAX_BLOCKS);
    for (let i = 0; i < blocks.length; i++) {
      await new Promise((r) => setTimeout(r, delayMs));
      try {
        this._sendMessageToPeer(originConn, Message.fromLegacyBody('BitcoinBlock', blocks[i].payload));
      } catch (sendErr) {
        console.warn('[HUB] Fabric resync BitcoinBlock send failed:', sendErr && sendErr.message ? sendErr.message : sendErr);
        break;
      }
    }
    if (this.settings && this.settings.debug) {
      console.debug('[HUB] Fabric peer resync completed for', originConn, 'bitcoinBlocks:', blocks.length);
    }
  }

  async _ensureGenesisMessage () {
    this._state.content = this._state.content || {};
    this._state.content.counts = this._state.content.counts || {};
    const map = this._getCollectionMap('messages');
    const existing = Object.values(map).find((entry) => entry && entry.type === 'GENESIS_MESSAGE');
    if (existing) {
      this._state.content.chain = this._state.content.chain || {};
      this._state.content.chain.genesis = existing.id;
      this._buildMessageTreeFromLog();
      return existing;
    }

    // Fresh state: use regular append flow so all persistence hooks apply.
    if (Object.keys(map).length === 0) {
      const created = await this._appendFabricMessage('GENESIS_MESSAGE', {
        service: '@fabric/hub',
        created: new Date().toISOString()
      });
      this._state.content.chain = this._state.content.chain || {};
      this._state.content.chain.genesis = created.id;
      return created;
    }

    // Legacy state without genesis: inject a single synthetic genesis at seq 0.
    const now = new Date().toISOString();
    const base = {
      seq: 0,
      type: 'GENESIS_MESSAGE',
      payload: { service: '@fabric/hub', migrated: true, created: now },
      created: now
    };
    const id = new Actor({ content: base }).id;
    map[id] = Object.assign({ id }, base);
    this._state.content.chain = this._state.content.chain || {};
    this._state.content.chain.genesis = id;
    this._buildMessageTreeFromLog();
    return map[id];
  }

  _buildMessageTreeFromLog () {
    const entries = this._getFabricMessages();
    const leaves = entries.map((entry) => crypto.createHash('sha256').update(JSON.stringify({
      seq: entry.seq,
      type: entry.type,
      payload: entry.payload
    })).digest('hex'));
    this._fabricMessageTree = new Tree({ leaves });
    if (this.fs) this.fs.tree = this._fabricMessageTree;
    const root = this._fabricMessageTree && this._fabricMessageTree.root
      ? this._fabricMessageTree.root
      : null;
    const rootHex = Buffer.isBuffer(root) ? root.toString('hex') : (root ? String(root) : null);
    this._state.content.chain = this._state.content.chain || {};
    this._state.content.chain.tree = {
      leaves: leaves.length,
      root: rootHex
    };
    this._state.content.chain.messages = entries.map((e) => e.id).filter(Boolean);
    return rootHex;
  }

  async _appendFabricMessage (type, payload = {}) {
    this._state.content = this._state.content || {};
    this._state.content.counts = this._state.content.counts || {};
    const map = this._getCollectionMap('messages');
    const nextSeq = Number(this._state.content.counts.messages || 0) + 1;
    const now = new Date().toISOString();
    const base = { seq: nextSeq, type: String(type), payload, created: now };
    const id = new Actor({ content: base }).id;
    const entry = Object.assign({ id }, base);

    let chainMessage = null;
    if (this.fs && typeof this.fs.addToChain === 'function') {
      // Stored chain record; `FABRIC_MESSAGE` was never registered and always encoded as P2P_BASE_MESSAGE.
      chainMessage = Message.fromVector(['P2P_BASE_MESSAGE', JSON.stringify(entry)]);
      const skip = HUB_PARENT_CHAIN_SKIP.has(String(type));
      const parent = skip
        ? Message.ZERO_PARENT
        : (this._outboundMessageTip || Message.ZERO_PARENT);
      Message.setMessageParent(chainMessage, parent);
      entry.parent = Message.parentHexOf(chainMessage);
      if (this._fabricKey) chainMessage.signWithKey(this._fabricKey);
      if (!skip && chainMessage.id) {
        this._outboundMessageTip = chainMessage.id;
        entry.frameId = chainMessage.id;
      }
    }

    map[id] = entry;
    this._state.content.counts.messages = nextSeq;
    if (String(type) === 'BitcoinBlock' && payload && payload.tip) {
      this._rememberBitcoinBlockTip(payload.tip);
    }
    this._capHeapCollections();
    this._buildMessageTreeFromLog();

    // Capture major state transitions in the Fabric Chain for deterministic replay.
    try {
      if (this.chain && typeof this.chain.proposeTransaction === 'function' && typeof this.chain.generateBlock === 'function') {
        this.chain.proposeTransaction({
          type: entry.type,
          seq: entry.seq,
          payload: entry.payload,
          created: entry.created
        });
        const block = await this.chain.generateBlock();
        if (block && block.id) {
          entry.chainBlock = block.id;
          entry.chainTip = this.chain.consensus || block.id;
        }
      }
    } catch (err) {
      console.error('[HUB] Failed to append message to Chain:', err && err.message ? err.message : err);
    }

    // Persist Fabric message log through Filesystem like other resources.
    if (this.fs && typeof this.fs.publish === 'function') {
      const filename = `messages/${String(nextSeq).padStart(12, '0')}.json`;
      await this.fs.publish(filename, entry);
    }

    // Also update CHAIN tip through Filesystem's native chain hook.
    if (chainMessage) {
      await this.fs.addToChain(chainMessage);
    }

    return entry;
  }

  _computeMerkleRootForMap (map = {}, entityName = 'Entry') {
    try {
      const collection = new Collection({
        name: entityName,
        data: map && typeof map === 'object' ? map : {}
      });
      const tree = collection.asMerkleTree();
      const root = tree && typeof tree.getRoot === 'function' ? tree.getRoot() : null;
      if (!root) return null;
      if (Buffer.isBuffer(root)) return root.toString('hex');
      if (typeof root === 'string') return root;
      return Buffer.from(root).toString('hex');
    } catch (err) {
      console.error('[HUB] Failed to compute Merkle root:', err && err.message ? err.message : err);
      return null;
    }
  }

  _computeMerkleRoots () {
    const collections = (this._state.content && this._state.content.collections) || {};
    const messageRoot = this._buildMessageTreeFromLog();
    const beaconRoot = (this.beacon && typeof this.beacon.merkleRoot === 'string') ? this.beacon.merkleRoot : null;
    return {
      documents: this._computeMerkleRootForMap(this._state.documents || {}, 'Document'),
      publishedDocuments: this._computeMerkleRootForMap(collections.documents || {}, 'PublishedDocument'),
      contracts: this._computeMerkleRootForMap(collections.contracts || {}, 'Contract'),
      fabricMessages: messageRoot,
      beacon: beaconRoot
    };
  }

  _refreshChainState (reason = 'update') {
    this._ensureResourceCollections();
    this._state.content.collections.chain = this._state.content.collections.chain || {};

    const roots = this._computeMerkleRoots();
    const rootsId = crypto.createHash('sha256').update(JSON.stringify(roots)).digest('hex');
    const now = new Date().toISOString();
    const tree = this._state.content.chain?.tree || this._state.content.fabricMessageTree || { leaves: 0, root: null };
    const genesis = this._state.content.chain?.genesis || this._state.content.genesisMessage || null;
    const messageIds = this._getFabricMessages().map((e) => e.id).filter(Boolean);

    this._state.content.chain = {
      id: rootsId,
      updatedAt: now,
      roots,
      tree,
      genesis,
      messages: messageIds
    };

    const history = this._state.content.collections.chain;
    if (!history[rootsId]) {
      history[rootsId] = {
        id: rootsId,
        created: now,
        reason,
        roots,
        tree
      };

      // Keep bounded history to avoid unbounded growth.
      const entries = Object.values(history).sort((a, b) => {
        const ta = new Date(a && a.created ? a.created : 0).getTime();
        const tb = new Date(b && b.created ? b.created : 0).getTime();
        return tb - ta;
      });
      const capped = entries.slice(0, 256);
      const compacted = {};
      for (const entry of capped) compacted[entry.id] = entry;
      this._state.content.collections.chain = compacted;
    }

    return this._state.content.chain;
  }

  /**
   * Finalizes the current state.
   */
  commit () {
    this._capHeapCollections();
    if (!this.fs) return;
    this._mergeSetupSettingsIntoStateContent();
    const body = JSON.stringify(this._state.content || {});
    this._lastStateWriteBytes = Buffer.byteLength(body, 'utf8');
    if (typeof this.fs.writeFile === 'function') {
      this.fs.writeFile('STATE', body);
      return;
    }
    if (typeof this.fs.publish === 'function') {
      this.fs.publish('STATE', body);
    }
  }

  /**
   * Log-only heap / retainer snapshot for agents (PM2 stdout). Does not mutate
   * durable stores — full replay of `messages/` + documents + STATE remains.
   * @returns {object|null}
   */
  _reportHeapTelemetry () {
    const snap = hubHeapTelemetry.logHubHeapTelemetry(this, { previous: this._lastHeapTelemetry });
    if (snap) {
      this._lastHeapTelemetry = snap;
      const heapUsed = snap.memory.heapUsed;
      if (this._heapThreshold && this._heapThreshold.check(heapUsed) && this._writeHeapSnapshot('threshold')) {
        this._heapThreshold.record(heapUsed);
      }
    }
    return snap;
  }

  /** @private */
  _heapSnapshotDir () {
    const storePath = path.resolve(hubStoreRoot(), this.settings && this.settings.fs && this.settings.fs.path ? this.settings.fs.path : 'stores/hub');
    return path.join(storePath, 'heap');
  }

  /**
   * Write a V8 heap snapshot under `<store>/heap/`.
   * @param {string} reason
   * @returns {string|null}
   */
  _writeHeapSnapshot (reason) {
    return hubHeapTelemetry.writeHeapSnapshot(this._heapSnapshotDir(), reason);
  }

  /**
   * Heap snapshots on a signal (default `SIGUSR2`) and, with
   * `FABRIC_HUB_HEAP_SNAPSHOT_MB`, when the heap first passes that size (then twice it, …).
   * @private
   */
  _startHeapSnapshots () {
    if (this._heapSnapshotSignal !== undefined) return;
    const cfg = hubHeapTelemetry.resolveHeapSnapshotSettings(this.settings);
    this._heapThreshold = cfg.thresholdBytes > 0 ? hubHeapTelemetry.createHeapThreshold(cfg) : null;
    this._heapSnapshotSignal = null;
    if (!cfg.signal) return;
    this._heapSnapshotOnSignal = () => this._writeHeapSnapshot('signal');
    try {
      process.on(cfg.signal, this._heapSnapshotOnSignal);
      this._heapSnapshotSignal = cfg.signal;
      console.log(hubHeapTelemetry.LOG_PREFIX, `kill -${cfg.signal.replace(/^SIG/, '')} ${process.pid} writes a heap snapshot to ${this._heapSnapshotDir()}`);
    } catch (err) {
      console.warn(hubHeapTelemetry.LOG_PREFIX, `cannot listen for ${cfg.signal}:`, err && err.message ? err.message : err);
    }
  }

  /** @private */
  _stopHeapSnapshots () {
    if (this._heapSnapshotSignal) process.removeListener(this._heapSnapshotSignal, this._heapSnapshotOnSignal);
    this._heapSnapshotSignal = undefined;
    this._heapThreshold = null;
  }

  /**
   * Start periodic `[HUB:HEAP]` lines (Beacon cadence by default). Idempotent.
   * @returns {void}
   */
  _startHeapTelemetry () {
    if (this._heapTelemetryTimer) return;
    if (!hubHeapTelemetry.isHeapTelemetryEnabled(this.settings)) return;
    this._startHeapSnapshots();
    const ms = hubHeapTelemetry.resolveHeapTelemetryIntervalMs(this.settings);
    this._reportHeapTelemetry();
    this._heapTelemetryTimer = setInterval(() => {
      this._reportHeapTelemetry();
    }, ms);
    if (typeof this._heapTelemetryTimer.unref === 'function') {
      this._heapTelemetryTimer.unref();
    }
    console.log(
      hubHeapTelemetry.LOG_PREFIX,
      'periodic telemetry every',
      ms,
      'ms (disable with FABRIC_HUB_HEAP_TELEMETRY=0)'
    );
  }

  /**
   * @returns {void}
   */
  _stopHeapTelemetry () {
    this._stopHeapSnapshots();
    if (!this._heapTelemetryTimer) return;
    try {
      clearInterval(this._heapTelemetryTimer);
    } catch (_) { /* ignore */ }
    this._heapTelemetryTimer = null;
  }

  /**
   * Record an ActivityStreams-style activity and broadcast it to UI clients.
   *
   * Activities are stored in-memory under `this._state.messages` and sent to
   * browsers via a `JSONPatch` message that updates `globalState.messages`
   * on the Bridge. This powers the Activity log / ActivityStream UI.
   *
   * @param {Object} activity Base activity object; minimally `{ type, object }`.
   * @returns {{ id: string, activity: Object }|null}
   */
  recordActivity (activity = {}) {
    try {
      if (!activity || typeof activity !== 'object') return null;
      if (looksLikeBulkSecurityAdvisory(activity) || looksLikeBulkSecurityAdvisory(activity.object)) {
        return null;
      }

      const actorId = (activity.actor && activity.actor.id) ||
        (this.agent && this.agent.identity && this.agent.identity.id) ||
        null;

      const base = Object.assign(
        {},
        activity,
        actorId && !activity.actor ? { actor: { id: actorId } } : {}
      );

      const objectWithCreated = Object.assign(
        {},
        base.object || {},
        {
          created: (base.object && base.object.created) || new Date().toISOString()
        }
      );
      base.object = objectWithCreated;

      const actor = new Actor({ content: base });
      const id = actor.id;

      this._state.messages = this._state.messages || {};
      this._state.messages[id] = base;
      this._state.messages = hubHeapBounds.capMapKeepNewest(
        this._state.messages,
        hubHeapBounds.MAX_ACTIVITY_MESSAGES,
        hubHeapBounds.activityTime
      );

      const patch = {
        op: 'add',
        path: `/messages/${id}`,
        value: base
      };

      const msg = Message.fromVector(['JSONPatch', JSON.stringify(patch)]);
      if (this._fabricKey) msg.signWithKey(this._fabricKey);
      if (this.http && typeof this.http.broadcast === 'function') {
        this.http.broadcast(msg);
      }

      return { id, activity: base };
    } catch (err) {
      console.error('[HUB] recordActivity error:', err);
      return null;
    }
  }

  /**
   * Cache chat messages in Hub state so browser reloads can rehydrate from GetNetworkStatus.
   * Accepts Hub classic (`object.content`) and application peers (`object.body` / channel / handle).
   * @param {object} chat Chat payload
   * @returns {{ id: string, message: object }|null}
   */
  _cacheChatMessage (chat = {}) {
    try {
      const defaultActorId = (this.agent && this.agent.identity && this.agent.identity.id)
        ? String(this.agent.identity.id)
        : 'unknown';
      const entry = normalizeP2pChatMessage(chat, { defaultActorId });
      if (!entry) return null;
      const actorId = chatActorIdOf(entry) || defaultActorId;
      const id = entry.object && entry.object.id
        ? String(entry.object.id)
        : `chat:${entry.object.created}:${actorId}`;
      this._state.messages = this._state.messages || {};
      this._state.messages[id] = entry;
      this._state.messages = hubHeapBounds.capMapKeepNewest(
        this._state.messages,
        hubHeapBounds.MAX_ACTIVITY_MESSAGES,
        hubHeapBounds.activityTime
      );
      return { id, message: entry };
    } catch (err) {
      console.warn('[HUB] _cacheChatMessage failed:', err && err.message ? err.message : err);
      return null;
    }
  }

  /**
   * Remove a document from the hub published collection (in-memory + persisted via {@link #commit}).
   * Does not delete the underlying `documents/<id>.json` file.
   * @param {string} documentId Normalized document id (sha256).
   * @returns {{ ok: boolean, message: (string|undefined)}}
   */
  _unpublishDocument (documentId) {
    const id = this._normalizeDocumentId(documentId);
    if (!id) return { ok: false, message: 'document id required' };
    this._ensureResourceCollections();
    this._state.content.collections.documents = this._state.content.collections.documents || {};
    const entry = this._state.content.collections.documents[id];
    if (!entry) return { ok: false, message: 'document not in published collection' };
    if (!entry.published) return { ok: false, message: 'document is not published' };
    delete this._state.content.collections.documents[id];
    this._state.content.counts = this._state.content.counts || {};
    const prev = Number(this._state.content.counts.documents || 0);
    this._state.content.counts.documents = Math.max(0, prev - 1);
    if (this._state.documents && this._state.documents[id] && this._state.documents[id].published) {
      const d = Object.assign({}, this._state.documents[id]);
      delete d.published;
      this._state.documents[id] = d;
    }
    return { ok: true };
  }

  /**
   * Remove an activity row and/or unpublish a document; persist a Fabric chain message and state.
   *
   * - Appends `_appendFabricMessage('Tombstone', …)` (sequential `messages/*.json`, chain, `fs.addToChain`).
   * - Broadcasts JSON Patch `remove` for activity rows and a `GenericMessage` `{ type: 'Tombstone', object }`
   *   so Bridge dispatches `fabric:tombstone` with `messageId` / `documentId`.
   *
   * @param {Object} options
   * @param {string} [options.messageId] Key in `this._state.messages` (omit to unpublish-only).
   * @param {string} [options.documentId] Published document id to remove from `collections.documents`.
   * @returns {Promise<{ status: string, messageId: (string|null|undefined), documentId: (string|null|undefined), message: (string|undefined)}>}
   */
  async recordTombstone (options = {}) {
    try {
      const messageId = typeof options.messageId === 'string' ? options.messageId.trim() : '';
      const documentId = options.documentId
        ? this._normalizeDocumentId(String(options.documentId).trim())
        : '';
      if (!messageId && !documentId) {
        return { status: 'error', message: 'messageId or documentId required' };
      }

      this._state.messages = this._state.messages || {};
      if (messageId && !this._state.messages[messageId]) {
        return { status: 'error', message: 'message not found' };
      }

      if (documentId) {
        const unp = this._unpublishDocument(documentId);
        if (!unp.ok) return { status: 'error', message: unp.message };
      }

      if (messageId) {
        delete this._state.messages[messageId];
        const patch = {
          op: 'remove',
          path: `/messages/${messageId}`
        };
        const msg = Message.fromVector(['JSONPatch', JSON.stringify(patch)]);
        if (this._fabricKey) msg.signWithKey(this._fabricKey);
        if (this.http && typeof this.http.broadcast === 'function') {
          this.http.broadcast(msg);
        }
      }

      await this._appendFabricMessage('Tombstone', {
        activityMessageId: messageId || null,
        documentId: documentId || null
      });
      this._refreshChainState('tombstone');
      this.commit();

      if (typeof this._pushNetworkStatus === 'function') {
        try {
          this._pushNetworkStatus();
        } catch (pushErr) {
          console.error('[HUB] recordTombstone pushNetworkStatus:', pushErr && pushErr.message ? pushErr.message : pushErr);
        }
      }

      const tombBody = JSON.stringify({
        type: 'Tombstone',
        object: {
          activityMessageId: messageId || null,
          documentId: documentId || null
        }
      });
      const tombEvt = Message.fromVector(['GenericMessage', tombBody]);
      if (this._fabricKey) tombEvt.signWithKey(this._fabricKey);
      if (this.http && typeof this.http.broadcast === 'function') {
        this.http.broadcast(tombEvt);
      }

      return {
        status: 'success',
        messageId: messageId || null,
        documentId: documentId || null
      };
    } catch (err) {
      console.error('[HUB] recordTombstone error:', err);
      return { status: 'error', message: err && err.message ? err.message : 'tombstone failed' };
    }
  }

  // TODO: upstream
  _addAllRoutes () {
    return this.http._addAllRoutes();
  }

  // TODO: upstream to @fabric/http (deprecate, should already exist there)
  _addRoute (options) {
    this.http._addRoute(options.method, options.route, options.handler);
    return this;
  }

  /**
   * Bitcoin Core P2P `addnode` targets for playnet/LAN regtest (not Fabric TCP peers).
   * Merges `settings.bitcoin.p2pAddNodes` with `FABRIC_BITCOIN_P2P_ADDNODES` (comma-separated).
   * For **regtest**, also appends `hub.fabric.pub:18444` unless `FABRIC_BITCOIN_SKIP_PLAYNET_PEER`
   * is set or `settings.bitcoin.skipPlaynetPeer` is true (this host is the playnet seed).
   * @returns {string[]}
   */
  _bitcoinP2pAddNodesList () {
    const out = [];
    const fromSettings = this.settings.bitcoin && Array.isArray(this.settings.bitcoin.p2pAddNodes)
      ? this.settings.bitcoin.p2pAddNodes
      : [];
    for (const p of fromSettings) {
      const s = String(p || '').trim();
      if (s) out.push(s);
    }
    const env = process.env.FABRIC_BITCOIN_P2P_ADDNODES;
    if (env && String(env).trim()) {
      for (const part of String(env).split(',')) {
        const s = part.trim();
        if (s) out.push(s);
      }
    }
    const envSkip = process.env.FABRIC_BITCOIN_SKIP_PLAYNET_PEER;
    const skipPlaynet = envSkip === '1' || envSkip === 'true'
      || (envSkip !== '0' && envSkip !== 'false'
        && !!(this.settings.bitcoin && this.settings.bitcoin.skipPlaynetPeer));
    const network = this.settings.bitcoin && this.settings.bitcoin.network;
    if (!skipPlaynet && network === 'regtest') {
      const playnet = String(process.env.FABRIC_BITCOIN_PLAYNET_PEER || 'hub.fabric.pub:18444').trim();
      if (playnet) out.push(playnet);
    }
    return [...new Set(out)];
  }

  /**
   * Bitcoin addnode targets and Fabric peers saved for joining a private network.
   * @returns {{ addnodes: string[], peers: string[] }}
   */
  _networkJoinSettings () {
    const read = (name) => {
      try {
        return hubNetworkJoin.parseHostPortList(this.setup ? this.setup.getSetting(name) : null);
      } catch (_) {
        return [];
      }
    };
    return {
      addnodes: read(hubNetworkJoin.SETTING_ADDNODES),
      peers: read(hubNetworkJoin.SETTING_PEERS)
    };
  }

  /**
   * Apply network-join targets now: bitcoind `addnode … add` and Fabric dials.
   * Failures are reported per target and never thrown.
   * @param {{ addnodes?: string[], peers?: string[] }} join
   * @returns {Promise<{ addnodes: Object[], peers: Object[] }>}
   */
  async _applyNetworkJoinLive (join = {}) {
    const result = { addnodes: [], peers: [] };
    const addnodes = Array.isArray(join.addnodes) ? join.addnodes : [];
    const peers = Array.isArray(join.peers) ? join.peers : [];
    if (addnodes.length) {
      this.settings.bitcoin = Object.assign({}, this.settings.bitcoin, {
        p2pAddNodes: [...new Set([...(this.settings.bitcoin && this.settings.bitcoin.p2pAddNodes) || [], ...addnodes])],
        skipPlaynetPeer: true
      });
    }
    if (peers.length) this.settings.peers = peers.slice();
    const bitcoin = this._getBitcoinService();
    for (const node of addnodes) {
      if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') {
        result.addnodes.push({ node, ok: false, error: 'Bitcoin service unavailable (applied at next start)' });
        continue;
      }
      try {
        await bitcoin._makeRPCRequest('addnode', [node, 'add']);
        result.addnodes.push({ node, ok: true });
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        // RPC_CLIENT_NODE_ALREADY_ADDED: already in the list is fine.
        result.addnodes.push(/already added/i.test(message)
          ? { node, ok: true, note: 'already added' }
          : { node, ok: false, error: message });
      }
    }
    for (const peer of peers) {
      try {
        result.peers.push({ peer: this._connectPeer(peer), ok: true });
      } catch (err) {
        result.peers.push({ peer, ok: false, error: err && err.message ? err.message : String(err) });
      }
    }
    return result;
  }

  /**
   * Admin: save and apply a `FabricLocalNetworkProfile` (from `npm run deploy`).
   * @param {Object} body `{ adminToken, profile }`
   * @returns {Promise<Object>}
   */
  async _rpcImportNetworkProfile (body = {}) {
    if (!this._verifyOperatorAdminToken(body.adminToken || body.token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const network = this.settings.bitcoin && this.settings.bitcoin.network;
    let parsed;
    try {
      parsed = hubNetworkJoin.profileToSettings(body.profile, { network });
    } catch (err) {
      return { status: 'error', message: err && err.message ? err.message : String(err) };
    }
    await this.setup.setSetting(hubNetworkJoin.SETTING_ADDNODES, parsed.settings[hubNetworkJoin.SETTING_ADDNODES]);
    await this.setup.setSetting(hubNetworkJoin.SETTING_PEERS, parsed.settings[hubNetworkJoin.SETTING_PEERS]);
    const applied = await this._applyNetworkJoinLive({
      addnodes: parsed.settings[hubNetworkJoin.SETTING_ADDNODES],
      peers: parsed.settings[hubNetworkJoin.SETTING_PEERS]
    });
    return {
      type: 'ImportNetworkProfileResult',
      status: 'success',
      network: parsed.network,
      instances: parsed.instances,
      applied
    };
  }

  /**
   * RPC call that may outlast core's 15 s client timeout, such as `scantxoutset`
   * over a full (non-regtest) UTXO set. Uses a copy of core's own client, auth
   * included, with a 5 minute timeout.
   * @private
   */
  _bitcoinSlowRPC (bitcoin, method, params = [], fallback = null) {
    const base = bitcoin && bitcoin.rpc;
    if (!base || !base.options || typeof base.request !== 'function') {
      return fallback ? fallback(method, params) : Promise.reject(new Error('RPC manager does not exist'));
    }
    if (!this._bitcoinSlowClient || this._bitcoinSlowClientBase !== base) {
      const jayson = require('jayson/lib/client');
      const options = Object.assign({}, base.options, { timeout: 300000 });
      this._bitcoinSlowClient = (bitcoin.settings && bitcoin.settings.secure) ? jayson.https(options) : jayson.http(options);
      this._bitcoinSlowClientBase = base;
    }
    this._bitcoinSlowRPCInflight = (this._bitcoinSlowRPCInflight || 0) + 1;
    return new Promise((resolve, reject) => {
      this._bitcoinSlowClient.request(method, params, (err, response) => {
        this._bitcoinSlowRPCInflight--;
        if (err) return reject(err);
        if (!response) return reject(new Error(`No response from RPC call ${method}`));
        if (response.error) {
          const re = response.error;
          const error = new Error(re && re.message ? re.message : JSON.stringify(re));
          if (re && re.code != null) error.code = re.code;
          return reject(error);
        }
        resolve(response.result);
      });
    });
  }

  /**
   * Send the RPC methods that walk the whole UTXO set through
   * `_bitcoinSlowRPC`, core's own sync (`gettxoutsetinfo`) included. A bare
   * `gettxoutsetinfo` (core asks on every block, for height and supply) skips
   * the UTXO set hash and shares one call per `BITCOIN_TXOUTSET_CACHE_MS`.
   * Core's supply sync runs in the background (on a cold node the walk takes
   * longer than the Hub waits for Bitcoin to become ready) and skips that
   * cache, which may hold an earlier tip's supply.
   * @private
   */
  _routeSlowBitcoinRPC (bitcoin) {
    if (!bitcoin || typeof bitcoin._makeRPCRequestOnce !== 'function' || bitcoin._hubSlowRPCRouted) return;
    const once = bitcoin._makeRPCRequestOnce.bind(bitcoin);
    bitcoin._makeRPCRequestOnce = (method, params = []) => {
      if (!BITCOIN_SLOW_RPC_METHODS.has(method)) return once(method, params);
      if (method === 'gettxoutsetinfo' && (!params || params.length === 0)) {
        return this._bitcoinTxOutSet.run('none', () => this._bitcoinSlowRPC(bitcoin, method, ['none'], once));
      }
      return this._bitcoinSlowRPC(bitcoin, method, params, once);
    };
    if (typeof bitcoin._syncSupply === 'function') {
      bitcoin._syncSupply = async () => {
        this._bitcoinSlowRPC(bitcoin, 'gettxoutsetinfo', ['none'], once).then((supply) => {
          if (!supply || supply.total_amount == null) return;
          if (bitcoin._state && bitcoin._state.content) bitcoin._state.content.supply = supply.total_amount;
          if (typeof bitcoin.commit === 'function') bitcoin.commit();
        }).catch((error) => {
          console.warn('[HUB] Bitcoin supply sync failed:', error && error.message ? error.message : error);
        });
        return bitcoin;
      };
    }
    bitcoin._hubSlowRPCRouted = true;
  }

  _getBitcoinService () {
    return this.bitcoin || null;
  }

  _ensureWorker () {
    if (this.worker) return this.worker;
    try {
      this.worker = new Worker(() => {});
      this.workers.push(this.worker);
      this.worker.on('error', (err) => {
        console.error('[HUB:WORKER] error:', err && err.message ? err.message : err);
      });
    } catch (e) {
      console.warn('[HUB:WORKER] init failed:', e && e.message ? e.message : e);
      this.worker = null;
    }
    return this.worker;
  }

  _parseDocumentOfferEnvelopeFromContent (content) {
    const text = String(content || '').trim();
    if (!text) return null;
    const parseJson = (s) => {
      try { return JSON.parse(s); } catch (_) { return null; }
    };
    const direct = parseJson(text);
    if (direct && direct.type === DOCUMENT_OFFER) return direct;
    const prefixed = /^\[DOCUMENT_OFFER\]\s*/i.test(text)
      ? parseJson(text.replace(/^\[DOCUMENT_OFFER\]\s*/i, ''))
      : null;
    if (prefixed && prefixed.type === DOCUMENT_OFFER) return prefixed;
    return null;
  }

  _offerValueSats (offer) {
    if (!offer || typeof offer !== 'object') return 0;
    const object = offer.object && typeof offer.object === 'object' ? offer.object : {};
    const sats = Number(object.rewardSats || object.valueSats || object.amountSats || 0);
    return Number.isFinite(sats) && sats > 0 ? Math.round(sats) : 0;
  }

  _normalizeWorkQueueStrategy (strategy) {
    const key = String(strategy || '').trim().toLowerCase();
    if (!WORK_QUEUE_STRATEGIES.has(key)) return 'highest_value_first';
    return key;
  }

  _loadWorkQueueStrategyFromSettings () {
    if (!this.setup || typeof this.setup.getSetting !== 'function') return this._workQueueStrategy;
    const saved = this.setup.getSetting('WORK_QUEUE_STRATEGY');
    this._workQueueStrategy = this._normalizeWorkQueueStrategy(saved);
    return this._workQueueStrategy;
  }

  async _setWorkQueueStrategy (strategy) {
    const next = this._normalizeWorkQueueStrategy(strategy);
    this._workQueueStrategy = next;
    if (this.setup && typeof this.setup.setSetting === 'function') {
      await this.setup.setSetting('WORK_QUEUE_STRATEGY', next);
    }
    this._sortWorkQueue();
    return next;
  }

  _enqueueWorkItem (item = {}) {
    const id = String(item.id || '').trim();
    if (!id || this._workQueueById.has(id)) return false;
    this._workQueueById.add(id);
    const valueSats = Number(item.valueSats || 0);
    this._workQueue.push({
      id,
      type: String(item.type || 'unknown'),
      sourcePeer: item.sourcePeer || '',
      createdAt: Date.now(),
      attempts: 0,
      valueSats: Number.isFinite(valueSats) ? Math.max(0, Math.round(valueSats)) : 0,
      payload: item.payload || {}
    });
    this._sortWorkQueue();
    this._drainWorkQueue().catch(() => {});
    return true;
  }

  _sortWorkQueue () {
    const strategy = this._normalizeWorkQueueStrategy(this._workQueueStrategy);
    this._workQueue.sort((a, b) => {
      if (strategy === 'fifo') {
        return Number(a.createdAt || 0) - Number(b.createdAt || 0);
      }
      if (strategy === 'oldest_high_value_first') {
        const createdDelta = Number(a.createdAt || 0) - Number(b.createdAt || 0);
        if (createdDelta !== 0) return createdDelta;
        return Number(b.valueSats || 0) - Number(a.valueSats || 0);
      }
      const valueDelta = Number(b.valueSats || 0) - Number(a.valueSats || 0);
      if (valueDelta !== 0) return valueDelta;
      return Number(a.createdAt || 0) - Number(b.createdAt || 0);
    });
  }

  async _executeWorkItem (item) {
    if (!item || typeof item !== 'object') return;
    if (item.type === 'document-offer-block-download') {
      const peer = String(item.sourcePeer || '').trim();
      const hashes = Array.isArray(item.payload.blockHashes) ? item.payload.blockHashes : [];
      if (!peer || !hashes.length) return;
      await this._requestMainchainBlocksFromPeer(peer, hashes);
      return;
    }
    if (item.type === 'contract-execution-offer') {
      const offer = item.payload.offer || {};
      const object = offer.object && typeof offer.object === 'object' ? offer.object : {};
      if (object.program && Array.isArray(object.program.steps)) {
        const run = runExecutionProgram(object.program, {});
        if (run && run.ok) {
          this.recordActivity({
            type: 'Run',
            object: {
              type: 'ExecutionOffer',
              id: String(item.id),
              stepsExecuted: Number(run.stepsExecuted || 0),
              valueSats: Number(item.valueSats || 0)
            }
          });
        }
      }
    }
  }

  async _drainWorkQueue () {
    if (this._workQueueBusy) return;
    this._workQueueBusy = true;
    try {
      while (this._workQueue.length) {
        this._sortWorkQueue();
        const next = this._workQueue.shift();
        if (!next) break;
        next.attempts = Number(next.attempts || 0) + 1;
        let requeued = false;
        try {
          await this._executeWorkItem(next);
        } catch (e) {
          if (next.attempts < 3) {
            this._workQueue.push(next);
            requeued = true;
          } else {
            console.warn('[HUB:WORKER] dropped work item after retries:', next.id, e && e.message ? e.message : e);
          }
        } finally {
          if (!requeued) this._workQueueById.delete(next.id);
        }
      }
    } finally {
      this._workQueueBusy = false;
    }
  }

  _ingestOfferFromChatMessage (chat = {}, originPeer = '') {
    const object = chat && chat.object && typeof chat.object === 'object' ? chat.object : {};
    const env = this._parseDocumentOfferEnvelopeFromContent(object.content || '');
    if (!env) return;
    const offerObject = env.object && typeof env.object === 'object' ? env.object : {};
    const valueSats = this._offerValueSats(env);
    const offerId = String(offerObject.offerId || offerObject.id || '').trim() || crypto.randomBytes(8).toString('hex');
    const explicitHashes = []
      .concat(offerObject.blockHash || [])
      .concat(Array.isArray(offerObject.blockHashes) ? offerObject.blockHashes : [])
      .map((h) => String(h || '').trim().toLowerCase())
      .filter((h) => this._isHex64(h));
    if (explicitHashes.length) {
      this._enqueueWorkItem({
        id: `offer:block:${offerId}`,
        type: 'document-offer-block-download',
        sourcePeer: originPeer || '',
        valueSats,
        payload: {
          offer: env,
          blockHashes: [...new Set(explicitHashes)]
        }
      });
    }
    if (offerObject.program && Array.isArray(offerObject.program.steps)) {
      this._enqueueWorkItem({
        id: `offer:contract:${offerId}`,
        type: 'contract-execution-offer',
        sourcePeer: originPeer || '',
        valueSats,
        payload: { offer: env }
      });
    }
  }

  _isHex64 (value) {
    return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value);
  }

  async _collectLocalMainchainInventorySummary () {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') return null;
    try {
      const [bestHashRaw, heightRaw, chainRaw] = await Promise.all([
        bitcoin._makeRPCRequest('getbestblockhash', []),
        bitcoin._makeRPCRequest('getblockcount', []),
        bitcoin._makeRPCRequest('getblockchaininfo', [])
      ]);
      const bestHash = String(bestHashRaw || '').trim();
      const height = Number(heightRaw);
      if (!this._isHex64(bestHash) || !Number.isFinite(height) || height < 0) return null;
      const recentHashes = [];
      const window = 16;
      const start = Math.max(0, height - (window - 1));
      for (let h = start; h <= height; h++) {
        try {
          const hash = await bitcoin._makeRPCRequest('getblockhash', [h]);
          if (this._isHex64(hash)) recentHashes.push(String(hash).toLowerCase());
        } catch (_) {}
      }
      return {
        network: chainRaw && chainRaw.chain ? String(chainRaw.chain) : undefined,
        height: Math.round(height),
        bestHash: bestHash.toLowerCase(),
        recentHashes
      };
    } catch (_) {
      return null;
    }
  }

  async _requestMainchainInventoryFromPeer (addressInput, reason = 'peer-open') {
    const address = this._resolvePeerAddress(addressInput);
    if (!address || !this.agent || !this.agent.connections || !this.agent.connections[address]) return false;
    const now = Date.now();
    const last = this._mainchainInventoryRequestCooldown.get(address) || 0;
    if (now - last < 15000) return false;
    this._mainchainInventoryRequestCooldown.set(address, now);
    try {
      const payload = {
        type: 'INVENTORY_REQUEST',
        actor: { id: this.agent.identity.id },
        object: {
          kind: 'mainchain',
          created: now,
          reason
        },
        target: String(address)
      };
      this._sendGenericFabricEnvelopeToPeer(address, payload);
      return true;
    } catch (_) {
      return false;
    }
  }

  async _requestMainchainBlocksFromPeer (addressInput, hashes = []) {
    const address = this._resolvePeerAddress(addressInput);
    if (!address || !this.agent || !this.agent.connections || !this.agent.connections[address]) return false;
    const uniq = [...new Set((Array.isArray(hashes) ? hashes : [])
      .map((h) => String(h || '').trim().toLowerCase())
      .filter((h) => this._isHex64(h)))].slice(0, 32);
    if (!uniq.length) return false;
    const key = `${address}|${uniq.join(',')}`;
    if (this._pendingMainchainBlockSyncRequests.has(key)) return false;
    this._pendingMainchainBlockSyncRequests.add(key);
    try {
      const payload = {
        type: 'INVENTORY_REQUEST',
        actor: { id: this.agent.identity.id },
        object: {
          kind: 'mainchain-blocks',
          created: Date.now(),
          hashes: uniq
        },
        target: String(address)
      };
      this._sendGenericFabricEnvelopeToPeer(address, payload);
      return true;
    } catch (_) {
      return false;
    } finally {
      setTimeout(() => this._pendingMainchainBlockSyncRequests.delete(key), 5000);
    }
  }

  async _applyMainchainBlocksFromInventoryItems (items = []) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') return { applied: 0, attempted: 0 };
    const rows = (Array.isArray(items) ? items : [])
      .filter((it) => it && this._isHex64(String(it.hash || '').trim()) && typeof it.hex === 'string' && it.hex.trim());
    rows.sort((a, b) => Number(a.height || 0) - Number(b.height || 0));
    let attempted = 0;
    let applied = 0;
    for (const row of rows) {
      attempted += 1;
      const hash = String(row.hash).toLowerCase();
      let alreadyHave = false;
      try {
        const header = await bitcoin._makeRPCRequest('getblockheader', [hash]);
        if (header && typeof header === 'object') alreadyHave = true;
      } catch (_) {}
      if (alreadyHave) continue;
      try {
        const result = await bitcoin._makeRPCRequest('submitblock', [String(row.hex).trim()]);
        if (result == null || result === 'duplicate' || result === 'duplicate-invalid' || result === 'duplicate-inconclusive') {
          applied += 1;
        }
      } catch (e) {
        if (this.settings && this.settings.debug) {
          console.warn('[HUB] submitblock failed for', hash, e && e.message ? e.message : e);
        }
      }
    }
    return { applied, attempted };
  }

  _getPayjoinService () {
    if (!this.payjoin) return null;
    if (this.settings && this.settings.payjoin && this.settings.payjoin.enable === false) return null;
    return this.payjoin;
  }

  /**
   * Does the Hub wallet own `address`? Used before the Hub contributes a coin
   * to a Payjoin output paying it. Throws when the wallet cannot answer
   * (callers fail closed).
   * @param {string} address
   * @returns {Promise<boolean>}
   */
  async _hubWalletOwnsAddress (address) {
    const info = await this._hubWalletRpc('getaddressinfo', [String(address || '').trim()]);
    if (!info || typeof info !== 'object' || info.error) throw new Error('getaddressinfo failed');
    return info.ismine === true;
  }

  /**
   * RPC against the Hub's named wallet (Payjoin sender and ownership checks).
   * @param {string} method
   * @param {Array} [params]
   * @returns {Promise<*>}
   */
  async _hubWalletRpc (method, params = []) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) throw new Error('Bitcoin service unavailable');
    if (typeof bitcoin._makeWalletRequest === 'function' && bitcoin.walletName) {
      if (typeof bitcoin._loadWallet === 'function') await bitcoin._loadWallet(bitcoin.walletName);
      return bitcoin._makeWalletRequest(method, params, bitcoin.walletName);
    }
    return bitcoin._makeRPCRequest(method, params);
  }

  /** @private WebSocket `GenericMessage` `{ type: 'PayjoinUpdate', object: { kind, id, status } }` */
  _broadcastPayjoinUpdate (kind, view) {
    try {
      if (!view || !this.http || typeof this.http.broadcast !== 'function') return;
      const body = JSON.stringify({ type: 'PayjoinUpdate', object: { kind, id: view.id, status: view.status, updatedAt: view.updatedAt } });
      const msg = Message.fromVector(['GenericMessage', body]);
      if (this._fabricKey) msg.signWithKey(this._fabricKey);
      this.http.broadcast(msg);
    } catch (_) {}
  }

  /** @private admin token on an HTTP request (no response sent) */
  _httpCallerIsOperator (req) {
    if (!this.setup || typeof this.setup.verifyAdminToken !== 'function') return false;
    return !!this.setup.verifyAdminToken(this._extractOptionalAdminTokenFromRequest(req));
  }

  /**
   * Payjoin hook for a Hub operation ({@link module:payjoinInternalOperations}).
   * Stub and not-applicable operations answer `{ payjoin: false, reason }`.
   * @param {string} opId
   * @returns {{ payjoin: boolean, reason: (string|undefined), service: (Object|undefined) }}
   */
  _payjoinHook (opId) {
    const payjoin = this._getPayjoinService();
    const op = payjoinInternalOperations.getOperation(opId);
    if (!op) return { payjoin: false, reason: 'unknown-operation' };
    if (op.status !== payjoinInternalOperations.STATUS.IMPLEMENTED) return { payjoin: false, reason: op.status };
    if (!payjoin || !payjoin.operationEnabled(opId)) return { payjoin: false, reason: 'disabled' };
    return { payjoin: true, service: payjoin };
  }

  /**
   * Split a payment destination into an address and, when it is a BIP21 URI
   * with `pj=`, that URI.
   * @param {Object} body `{ bip21?, to?, address? }`
   * @returns {{ address: string, bip21: string, amountSats: (number|null) }}
   */
  _paymentDestination (body = {}) {
    const raw = String(body.bip21 || body.to || body.address || '').trim();
    if (!/^bitcoin:/i.test(raw)) return { address: raw, bip21: '', amountSats: null };
    try {
      const parsed = parseBip21Uri(raw);
      const amount = parsed.amount != null ? Math.round(Number(parsed.amount) * 1e8) : null;
      return {
        address: String(parsed.address || ''),
        bip21: parsed.extras && parsed.extras.pj ? raw : '',
        amountSats: Number.isSafeInteger(amount) && amount > 0 ? amount : null
      };
    } catch (_) {
      return { address: '', bip21: '', amountSats: null };
    }
  }

  /**
   * Pay through Payjoin when `walletSend` is enabled and the destination has `pj=`.
   * Returns null when Payjoin does not apply (pay the plain address);
   * throws when it applies and fails (nothing was broadcast).
   * @param {Object} body payment request
   * @param {number} amountSats
   * @returns {Promise<(Object|null)>} send view
   */
  async _maybePayjoinSend (body, amountSats) {
    const dest = this._paymentDestination(body);
    if (!dest.bip21) return null;
    const hook = this._payjoinHook('walletSend');
    if (!hook.payjoin) return null;
    if (dest.amountSats != null && Number(amountSats) > 0 && dest.amountSats !== Math.round(Number(amountSats))) {
      throw new Error('amountSats does not match the BIP21 amount.');
    }
    const send = await hook.service.createSend({
      bip21: dest.bip21,
      feeRateSatVb: Number(body.feeRateSatVb) > 0 ? Number(body.feeRateSatVb) : undefined,
      operation: 'walletSend'
    });
    if (send.status !== 'broadcast') {
      const err = new Error(`Payjoin send ${send.status}: ${(send.error && send.error.message) || 'no transaction'}`);
      err.payjoinSend = send;
      throw err;
    }
    try {
      this._mergePersistedTxLabel(String(send.txid), 'payjoin_send', { sendId: send.id, destination: send.address });
    } catch (_) {}
    return send;
  }

  _getPeeringService () {
    if (!this.peering) return null;
    if (this.settings && this.settings.peering && this.settings.peering.enable === false) return null;
    return this.peering;
  }

  /**
   * Enrich HTTP `OPTIONS /` with Application Resource Contract identity,
   * peering service pointers, optional regtest Beacon faucet discovery, and
   * (when available) a live OracleAttestation so application peers can
   * discover hubs without a hard-coded path.
   */
  _wireHttpOptionsContract () {
    if (!this.http || typeof this.http.setOptionsEnricher !== 'function') return;
    this.http.setOptionsEnricher(() => {
      const services = {};
      let status;
      const peering = this._getPeeringService();
      if (peering) {
        const base = (peering.settings && peering.settings.endpointBasePath) || '/services/peering';
        services.peering = {
          endpointBasePath: base,
          kind: 'PeeringCapability',
          attestationType: 'OracleAttestation',
          attestationUrl: `${String(base).replace(/\/$/, '')}/attestation`
        };
        try {
          if (typeof peering.buildOracleAttestation === 'function' && peering.key) {
            status = { oracleAttestation: peering.buildOracleAttestation() };
          }
        } catch (_) { /* key/hub not ready yet */ }
      }

      // Beacon faucet: advertise only on regtest when Bitcoin is up. Never on
      // signet/mainnet — peers must treat absence as "no faucet".
      try {
        const faucet = this._buildOptionsFaucetService();
        if (faucet) services.faucet = faucet;
      } catch (_) { /* ignore */ }

      let contract;
      try {
        if (this.contract) {
          const definition = {
            name: 'hub.fabric.pub',
            description: (this.http.settings && this.http.settings.description) ||
              'Fabric Hub — rendezvous, documents, and peer mesh coordination',
            state: (this.contract.state && typeof this.contract.state === 'object')
              ? this.contract.state
              : (this.settings && this.settings.state) || {}
          };
          contract = {
            id: this.contract.id != null ? String(this.contract.id) : undefined,
            definition,
            messageType: 'CONTRACT_PUBLISH'
          };
        }
      } catch (_) { /* ignore */ }

      return {
        contract,
        services,
        status,
        fabricCapabilities: {
          p2p: true,
          webrtcSignaling: true,
          contractPublish: true
        }
      };
    });
    if (this.http.settings) {
      this.http.settings.description = this.http.settings.description ||
        'Fabric Hub — rendezvous, documents, and peer mesh coordination';
    }
  }

  /**
   * OPTIONS `services.faucet` from live Bitcoin / Beacon state (regtest only).
   * @returns {object|null}
   */
  _buildOptionsFaucetService () {
    const bitcoin = this._getBitcoinService();
    const network = (bitcoin && bitcoin.network) ||
      (this.settings && this.settings.bitcoin && this.settings.bitcoin.network) ||
      null;
    if (!bitcoinFaucetCapability.isFaucetNetwork(network)) return null;

    const cached = this._state &&
      this._state.content &&
      this._state.content.services &&
      this._state.content.services.bitcoin &&
      this._state.content.services.bitcoin.status;
    const beaconCached = cached && cached.beacon && typeof cached.beacon === 'object'
      ? cached.beacon
      : null;
    const beaconLive = this.beacon && this.beacon.state && typeof this.beacon.state === 'object'
      ? this.beacon.state
      : null;

    let balanceSats = null;
    if (beaconCached && beaconCached.balanceSats != null) {
      balanceSats = Number(beaconCached.balanceSats);
    } else if (beaconLive && beaconLive.balanceSats != null) {
      balanceSats = Number(beaconLive.balanceSats);
    } else if (cached && cached.balance != null && Number.isFinite(Number(cached.balance))) {
      balanceSats = Math.round(Number(cached.balance) * 1e8);
    }

    let beaconClock = null;
    if (beaconCached && beaconCached.clock != null) beaconClock = Number(beaconCached.clock);
    else if (beaconLive && beaconLive.clock != null) beaconClock = Number(beaconLive.clock);

    const bitcoinAvailable = !!(bitcoin && (!cached || cached.available !== false));

    return bitcoinFaucetCapability.buildFaucetServiceDescriptor({
      network,
      bitcoinAvailable,
      balanceSats,
      beaconClock,
      endpointBasePath: bitcoinFaucetCapability.FAUCET_ENDPOINT
    });
  }

  _getChallengeService () {
    if (!this.challenge) return null;
    if (this.settings && this.settings.challenge && this.settings.challenge.enable === false) return null;
    return this.challenge;
  }

  /**
   * Persisted federation policy from `stores/hub/STATE` `.settings.DISTRIBUTED_FEDERATION`, when present.
   * @returns {{ validators: string[], threshold: (number|undefined)}|undefined}
   */
  _distributedFederationPersisted () {
    if (!this.setup || typeof this.setup.getSetting !== 'function') return undefined;
    const p = this.setup.getSetting('DISTRIBUTED_FEDERATION');
    if (p == null || typeof p !== 'object') return undefined;
    return p;
  }

  /**
   * The operator's saved single federation policy, for import as a named federation.
   * @returns {{ validators: string[], threshold: number, name: string }|null}
   */
  _getDistributedFederationPolicyForImport () {
    const p = this._distributedFederationPersisted();
    if (!p || !Array.isArray(p.validators) || !p.validators.length) return null;
    const threshold = p.threshold != null ? Number(p.threshold) : 1;
    return { validators: p.validators.slice(), threshold, name: 'Federation policy' };
  }

  _distributedFederationPolicySource () {
    const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
    if (env && String(env).trim()) return 'env';
    if (this._distributedFederationPersisted() != null) return 'persisted';
    return 'default';
  }

  /**
   * Chain scan for `fabfed` OP_RETURN federation announcements (regtest default on).
   */
  _federationRegistryScanEnabled () {
    const env = process.env.FABRIC_FEDERATION_CHAIN_SCAN;
    if (env === '0' || env === 'false') return false;
    if (env === '1' || env === 'true') return true;
    const cfg = this.settings.bitcoin && this.settings.bitcoin.federationRegistryScan;
    if (cfg && cfg.enable === false) return false;
    if (cfg && cfg.enable === true) return true;
    const btc = this._getBitcoinService();
    return !!(btc && btc.network === 'regtest');
  }

  /**
   * When setup has no `DISTRIBUTED_FEDERATION` JSON, restore from Fabric `federations/POLICY_SNAPSHOT`.
   */
  async _hydrateDistributedFederationFromFsSnapshot () {
    const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
    if (env && String(env).trim()) return;
    const persisted = this._distributedFederationPersisted();
    if (persisted && Array.isArray(persisted.validators) && persisted.validators.length) return;
    const snap = federationRegistry.loadPolicySnapshot(this.fs);
    if (!snap || !Array.isArray(snap.validators) || !snap.validators.length) return;
    const validators = snap.validators.map((v) => String(v || '').trim()).filter(Boolean);
    if (!validators.length) return;
    let threshold = snap.threshold != null ? Number(snap.threshold) : 1;
    if (!Number.isFinite(threshold) || threshold < 1) threshold = 1;
    if (validators.length && threshold > validators.length) threshold = validators.length;
    const signatureScheme = normalizeFederationSignatureScheme(snap.signatureScheme);
    try {
      await this.setup.setSetting('DISTRIBUTED_FEDERATION', {
        validators: validators.slice(),
        threshold,
        signatureScheme
      });
    } catch (e) {
      console.warn('[HUB:FEDERATION] hydrate from Fabric snapshot failed:', e && e.message ? e.message : e);
      return;
    }
    if (!this.settings.distributed) this.settings.distributed = {};
    if (!this.settings.distributed.federation) this.settings.distributed.federation = {};
    this.settings.distributed.federation.validators = validators.slice();
    this.settings.distributed.federation.threshold = threshold;
    this.settings.distributed.federation.signatureScheme = signatureScheme;
    console.log('[HUB:FEDERATION] Restored distributed federation policy from Fabric filesystem (federations/POLICY_SNAPSHOT).');
  }

  /**
   * Seed `federations/REGISTRY`, hydrate policy from snapshot, mirror current setup policy to disk.
   */
  async _bootstrapFederationFilesystem () {
    if (!this.fs) return;
    try {
      await this._hydrateDistributedFederationFromFsSnapshot();
      const fed = this.settings && Array.isArray(this.settings.federations) ? this.settings.federations : [];
      await federationRegistry.seedRegistryFromSettings(this.fs, fed);
      const snap = this._distributedFederationPersisted();
      if (snap && Array.isArray(snap.validators)) {
        await federationRegistry.persistPolicySnapshot(this.fs, {
          validators: snap.validators,
          threshold: snap.threshold != null ? Number(snap.threshold) : this._distributedFederationThresholdEffective(),
          signatureScheme: this._distributedFederationSignatureSchemeEffective(),
          source: this._distributedFederationPolicySource()
        });
      }
    } catch (e) {
      console.warn('[HUB:FEDERATION] bootstrap filesystem:', e && e.message ? e.message : e);
    }
  }

  async _maybeScanFederationRegistryBlock (blockHash, height, preloadedBlock) {
    if (!this._federationRegistryScanEnabled() || !blockHash) return;
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') return;
    try {
      const loaded = preloadedBlock && typeof preloadedBlock === 'object' ? preloadedBlock : null;
      const hasVerboseTx = !!(loaded && Array.isArray(loaded.tx) && loaded.tx.some((t) => t && typeof t === 'object' && Array.isArray(t.vout)));
      const block = hasVerboseTx ? loaded : await bitcoin._makeRPCRequest('getblock', [blockHash, 2]);
      if (!block) return;
      const anns = federationRegistry.extractFederationAnnouncementsFromBlock(
        block,
        Number.isFinite(Number(height)) ? Number(height) : -1
      );
      await federationRegistry.mergeAnnouncementsIntoRegistry(
        this.fs,
        anns,
        Number.isFinite(Number(height)) ? Number(height) : null
      );
      if (anns.length && this.settings.debug) {
        console.log('[HUB:FEDERATION:SCAN]', `height ${height}`, anns.length, 'fabfed announcement(s)');
      }
    } catch (e) {
      console.warn('[HUB:FEDERATION:SCAN]', e && e.message ? e.message : e);
    }
  }

  _handleDistributedFederationRegistryRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const reg = federationRegistry.loadRegistry(this.fs);
      res.status(200).json({
        type: 'FederationRegistry',
        path: federationRegistry.REGISTRY_PATH,
        policySnapshotPath: federationRegistry.POLICY_SNAPSHOT_PATH,
        ...reg
      });
    });
  }

  /**
   * Federation validator pubkeys (hex) for Beacon epoch witnesses — env, then persisted setting, then in-memory defaults.
   * @returns {string[]}
   */
  _distributedFederationValidatorsFromEnv () {
    const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
    if (env && String(env).trim()) {
      return String(env).split(',').map((s) => s.trim()).filter(Boolean);
    }
    const persisted = this._distributedFederationPersisted();
    if (persisted && Array.isArray(persisted.validators)) {
      return persisted.validators.filter((v) => typeof v === 'string' && v.trim()).map((s) => s.trim());
    }
    const v = this.settings && this.settings.distributed && this.settings.distributed.federation &&
      this.settings.distributed.federation.validators;
    return Array.isArray(v) ? v.slice() : [];
  }

  /**
   * M-of-N threshold aligned with {@link #_distributedFederationValidatorsFromEnv} source order.
   * @returns {number}
   */
  _distributedFederationThresholdEffective () {
    const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
    if (env && String(env).trim()) {
      return Math.max(1, Number(process.env.FABRIC_DISTRIBUTED_FEDERATION_THRESHOLD) || 1);
    }
    const persisted = this._distributedFederationPersisted();
    if (persisted && Array.isArray(persisted.validators)) {
      const t = persisted.threshold != null ? Number(persisted.threshold) : NaN;
      if (Number.isFinite(t) && t >= 1) return t;
      return 1;
    }
    return Math.max(1, Number(
      (this.settings && this.settings.distributed && this.settings.distributed.federation &&
        this.settings.distributed.federation.threshold) ||
        process.env.FABRIC_DISTRIBUTED_FEDERATION_THRESHOLD || 1
    ));
  }

  /**
   * Witness scheme aligned with {@link #_distributedFederationValidatorsFromEnv} source order.
   * Env validators honor `FABRIC_DISTRIBUTED_FEDERATION_SIGNATURE_SCHEME` (`schnorr` or `bls`).
   * @returns {'schnorr'|'bls'}
   */
  _distributedFederationSignatureSchemeEffective () {
    const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
    if (env && String(env).trim()) {
      return normalizeFederationSignatureScheme(process.env.FABRIC_DISTRIBUTED_FEDERATION_SIGNATURE_SCHEME);
    }
    const persisted = this._distributedFederationPersisted();
    if (persisted && Array.isArray(persisted.validators)) {
      return normalizeFederationSignatureScheme(persisted.signatureScheme);
    }
    const configured = this.settings && this.settings.distributed && this.settings.distributed.federation
      && this.settings.distributed.federation.signatureScheme;
    return normalizeFederationSignatureScheme(configured);
  }

  /**
   * Whether trusted sidechain apply (no federation witness) is allowed.
   * Disabled by default; regtest/playnet only via env or explicit setting.
   * @returns {boolean}
   */
  _allowTrustedSidechainPatch () {
    if (process.env.FABRIC_SIDECHAIN_TRUSTED_PATCH === '1') return true;
    const cfg = this.settings && this.settings.distributed &&
      this.settings.distributed.allowTrustedSidechainPatch;
    return cfg === true;
  }

  /**
   * Fail-closed beacon epoch witness verification when federation validators are configured.
   * @returns {boolean}
   */
  _federationWitnessFailClosedEffective () {
    const beaconCfg = (this.settings && this.settings.beacon) || {};
    if (beaconCfg.federationWitnessFailClosed === false) return false;
    if (beaconCfg.federationWitnessFailClosed === true) return true;
    return this._distributedFederationValidatorsFromEnv().length > 0;
  }

  _reapplyBeaconFederationPolicy () {
    if (!this.beacon || typeof this.beacon.attach !== 'function') return;
    try {
      const validators = this._distributedFederationValidatorsFromEnv();
      const thresholdRaw = this._distributedFederationThresholdEffective();
      const federationThreshold = validators.length ? thresholdRaw : Math.max(1, thresholdRaw);
      this.beacon.attach({
        fs: this.fs,
        key: this._cosignerKey,
        federationValidators: validators,
        federationThreshold,
        federationSignatureScheme: this._distributedFederationSignatureSchemeEffective(),
        federationWitnessFailClosed: this._federationWitnessFailClosedEffective(),
        getSidechainSnapshotForEpoch: () => this._getSidechainSnapshotForBeacon(),
        getContractsSnapshotForEpoch: () => this._getContractsSnapshotForBeacon()
      });
    } catch (e) {
      console.warn('[HUB:FEDERATION] beacon.attach reapply failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * Same validator list + threshold as {@link #_submitSidechainStatePatch} (env + persisted + settings).
   * Used for `/services/distributed/manifest` and epoch JSON so operators see what the hub enforces even when
   * the Beacon has not called {@link Beacon#attach} yet (e.g. Bitcoin RPC not ready).
   * @returns {{ validators: string[], threshold: number, signatureScheme: string }}
   */
  _getEffectiveFederationPolicyForDistributedHttp () {
    const validators = this._distributedFederationValidatorsFromEnv();
    const threshold = this._distributedFederationThresholdEffective();
    return {
      validators,
      threshold: validators.length ? threshold : 1,
      signatureScheme: this._distributedFederationSignatureSchemeEffective()
    };
  }

  _getDistributedManifestJson () {
    const programHash = (this.settings.distributed && this.settings.distributed.programHash) ||
      (this.contract && this.contract.id) ||
      'unknown';
    const manifest = {
      version: 1,
      programId: (this.settings.distributed && this.settings.distributed.programId) || '@fabric/hub',
      programHash: String(programHash),
      allowedMessageTypes: [
        'BEACON_EPOCH',
        'SIDECHAIN_STATE_PATCH',
        'P2P_CHAT_MESSAGE',
        'P2P_FILE_SEND',
        'JSONCall',
        'CONTRACT_PUBLISH',
        'CONTRACT_MESSAGE'
      ],
      federation: null,
      sidechainPolicy: this._getSidechainPathPolicy()
    };
    const fp = this._getEffectiveFederationPolicyForDistributedHttp();
    if (fp.validators.length) {
      const softPolicy = this._federationAuthoritySoftPolicy();
      const publisher = this._federationAuthorityPublisher(fp.validators);
      manifest.federation = {
        validators: fp.validators,
        threshold: fp.threshold,
        publisher: publisher || fp.validators[0] || null,
        csvBlocks: softPolicy.csvBlocks,
        softMode: softPolicy.softMode,
        signatureScheme: fp.signatureScheme,
        spendPolicy: {
          publisher: publisher || fp.validators[0] || null,
          validators: fp.validators,
          threshold: fp.threshold,
          csvBlocks: softPolicy.csvBlocks,
          softMode: softPolicy.softMode,
          internalKeyMode: this._federationInternalKeyMode()
        }
      };
    }
    const parsed = DistributedExecution.parseDistributedManifestV1(manifest);
    const out = parsed.ok ? { ...parsed.manifest } : { ...manifest };
    if (out.federation && typeof out.federation === 'object') {
      out.federation = Object.assign({}, out.federation, {
        signatureScheme: fp.signatureScheme
      });
    }
    try {
      out.trackedApplicationContracts = this._getTrackedContractsSummary();
    } catch (_) {
      out.trackedApplicationContracts = null;
    }
    try {
      let hubId = (this.agent && this.agent.id) ? String(this.agent.id).trim() : '';
      if (!hubId && this._fabricKey && this._fabricKey.pubkey) {
        hubId = String(this._fabricKey.pubkey).trim();
      }
      out.hubFabricPeerId = hubId || null;
    } catch (_) {
      out.hubFabricPeerId = null;
    }
    try {
      const vs = this._buildFederationVaultSummary();
      if (vs && vs.status === 'ok' && vs.address) {
        out.federationVault = {
          address: vs.address,
          spendAddress: vs.spendAddress || vs.address,
          csvBlocks: vs.spendPolicy && vs.spendPolicy.csvBlocks,
          depositMaturityBlocks: (vs.policy && vs.policy.depositMaturityBlocks)
            || (vs.spendPolicy && vs.spendPolicy.csvBlocks),
          softMode: vs.spendPolicy && vs.spendPolicy.softMode,
          publisher: vs.spendPolicy && vs.spendPolicy.publisher,
          internalKeyMode: (vs.spendPolicy && vs.spendPolicy.internalKeyMode)
            || this._federationInternalKeyMode(),
          scheme: vs.policy && vs.policy.scheme,
          spendPolicy: vs.spendPolicy || null,
          leaves: Array.isArray(vs.leaves) ? vs.leaves : [],
          endpoints: vs.endpoints || null,
          beaconContractId: this._beaconContractId || null,
          authorityUnity: this._beaconAuthorityUnity || vs.authorityUnity || null
        };
      } else if (vs && vs.status === 'no_validators') {
        out.federationVault = { status: 'no_validators', message: vs.message || null };
      } else if (vs && vs.status === 'error') {
        out.federationVault = { status: 'error', message: vs.message || null };
      }
    } catch (_) {
      out.federationVault = null;
    }
    if (this._beaconContractId) {
      out.beaconContractId = this._beaconContractId;
    }
    try {
      if (beaconContractDefinition && typeof beaconContractDefinition.beaconRedeploySteps === 'function') {
        out.beaconRedeploy = beaconContractDefinition.beaconRedeploySteps();
      }
    } catch (_) { /* optional */ }
    return out;
  }

  /**
   * Contract path policy for statechain patches (settings.distributed.sidechainPolicy or env).
   * @returns {object|null}
   */
  _getSidechainPathPolicy () {
    const ensureNamespaces = (policy) => {
      if (!policy) return policy;
      const allowed = Array.isArray(policy.allowedPathPrefixes)
        ? policy.allowedPathPrefixes.slice()
        : null;
      if (!allowed) return policy;
      if (!allowed.includes('/namespaces')) allowed.push('/namespaces');
      // RSI service snapshots live under `/services/rsi` (prefix `/services`).
      if (!allowed.includes('/services')) allowed.push('/services');
      if (!allowed.includes('/federationReserve')) allowed.push('/federationReserve');
      return Object.assign({}, policy, { allowedPathPrefixes: allowed });
    };

    const hasFederation = this._distributedFederationValidatorsFromEnv().length > 0;
    const federationBase = () => Federation.defaultSidechainPolicy();

    const fromSettings = this.settings && this.settings.distributed &&
      this.settings.distributed.sidechainPolicy;
    if (fromSettings && typeof fromSettings === 'object') {
      return ensureNamespaces(sidechainState.parseStatechainPathPolicy(fromSettings));
    }
    const allowed = process.env.FABRIC_SIDECHAIN_ALLOWED_PATHS;
    if (allowed && String(allowed).trim()) {
      const base = hasFederation ? federationBase() : {};
      return ensureNamespaces(sidechainState.parseStatechainPathPolicy(Object.assign({}, base, {
        allowedPathPrefixes: String(allowed).split(',').map((s) => s.trim()).filter(Boolean),
        maxOps: Math.max(1, Number(process.env.FABRIC_SIDECHAIN_MAX_OPS) || base.maxOps || 64)
      })));
    }
    const maxOps = process.env.FABRIC_SIDECHAIN_MAX_OPS;
    if (maxOps != null && String(maxOps).trim() !== '') {
      const base = hasFederation ? federationBase() : {};
      return ensureNamespaces(sidechainState.parseStatechainPathPolicy(Object.assign({}, base, {
        maxOps: Math.max(1, Number(maxOps) || 64)
      })));
    }
    // When federation validators are configured, never leave path policy open (Liquid lesson).
    if (hasFederation) {
      return ensureNamespaces(sidechainState.parseStatechainPathPolicy(federationBase()));
    }
    // null = no path restrictions (`/namespaces` seals allowed) — desktop without federation.
    return null;
  }

  /**
   * Policy for contract-namespace patches (null when unrestricted / no federation).
   * @param {object} [entry] Accepted tracked contract entry
   * @returns {object|null}
   * @private
   */
  _getContractSidechainPathPolicy (entry = null) {
    const fromDef = entry && entry.definition && entry.definition.sidechainPolicy;
    if (fromDef && typeof fromDef === 'object') {
      return sidechainState.parseStatechainPathPolicy(fromDef)
        || Federation.defaultSidechainPolicy();
    }
    const root = this._getSidechainPathPolicy();
    if (root) return root;
    if (this._distributedFederationValidatorsFromEnv().length === 0) return null;
    return Federation.defaultSidechainPolicy();
  }

  _getSidechainStateJson () {
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    return {
      type: 'SidechainState',
      version: this._sidechainState.version != null ? Number(this._sidechainState.version) : 1,
      clock: Number(this._sidechainState.clock) || 0,
      stateDigest: sidechainState.stateDigest(this._sidechainState),
      content: this._sidechainState.content || {},
      policy: this._getSidechainPathPolicy()
    };
  }

  _getSidechainJournalJson (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    return {
      type: 'SidechainJournal',
      ...sidechainState.summarizeJournal(this.fs, {
        limit: req.limit,
        includePatches: !!req.includePatches
      })
    };
  }

  _getSidechainSnapshotsJson (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    return {
      type: 'SidechainSnapshots',
      ...sidechainState.summarizeSnapshots(this.fs, {
        limit: req.limit,
        includeContent: !!req.includeContent
      })
    };
  }

  /**
   * Snapshot of sidechain logical head for Beacon epoch payloads (`payload.sidechain`).
   * @returns {{ clock: number, stateDigest: string }}
   */
  _getSidechainSnapshotForBeacon () {
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    return {
      clock: Number(this._sidechainState.clock) || 0,
      stateDigest: sidechainState.stateDigest(this._sidechainState)
    };
  }

  /**
   * Snapshot of accepted tracked application contracts for Beacon epochs (`payload.contracts`).
   * This is the federation-facing Merkle root of published contracts the operator accepted.
   * @returns {{ clock: number, stateDigest: string, merkleRoot: string, kind: string, acceptedCount: number }}
   */
  _getContractsSnapshotForBeacon () {
    const state = this._ensureTrackedContracts();
    return trackedApplicationContracts.beaconSnapshot(state);
  }

  /**
   * Gossip a FederationSignRequest / FederationSignResponse (GenericMessage JSON).
   * @param {object} body
   * @private
   */
  _broadcastFederationSignMessage (body) {
    if (!body || typeof body !== 'object') return;
    if (typeof this.http.broadcast !== 'function' && !(this.agent && typeof this.agent.relayFrom === 'function')) {
      return;
    }
    const payload = JSON.stringify(body);
    const msg = Message.fromVector(['GenericMessage', payload]);
    if (this._fabricKey) msg.signWithKey(this._fabricKey);
    if (typeof this.http.broadcast === 'function') this.http.broadcast(msg);
    if (this.agent && typeof this.agent.relayFrom === 'function') {
      this.agent.relayFrom('_hub', msg).catch(() => {});
    }
  }

  /**
   * True when a peer epoch payload matches this Hub's locally computed digests
   * (contracts Merkle root + sidechain head). Clock may differ until seal.
   * @param {object} epoch
   * @returns {boolean}
   * @private
   */
  _federationEpochMatchesLocalDigests (epoch) {
    if (!epoch || typeof epoch !== 'object') return false;
    try {
      const validatorsConfigured = this._distributedFederationValidatorsFromEnv().length > 0;
      const contracts = this._getContractsSnapshotForBeacon();
      const sidechain = this._getSidechainSnapshotForBeacon();
      const dig = Federation.verifyLocalEpochDigests(
        epoch,
        sidechain,
        contracts,
        { failClosed: validatorsConfigured }
      );
      return !!dig.ok;
    } catch (_) {
      return false;
    }
  }

  /**
   * Production pre-sign gate: digests + reserve conservation (Liquid lesson).
   * @param {object} [epoch]
   * @returns {{ ok: true, checks: string[] }|{ ok: false, error: string, checks: string[] }}
   * @private
   */
  _federationValidatorSignGate (epoch = null) {
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    return Federation.evaluateValidatorSignGate({
      epoch: epoch || null,
      localSidechain: this._getSidechainSnapshotForBeacon(),
      localContracts: this._getContractsSnapshotForBeacon(),
      sidechainContent: (this._sidechainState && this._sidechainState.content) || {},
      failClosed: this._distributedFederationValidatorsFromEnv().length > 0
    });
  }

  /**
   * Sign a pending federation epoch round with the Hub root key and gossip the response.
   * @param {object} signRequest
   * @returns {Promise<object|null>}
   * @private
   */
  async _maybeAutoSignFederationEpoch (signRequest) {
    if (!this.beacon || !signRequest || !signRequest.commitmentDigest) return null;
    const validators = this._distributedFederationValidatorsFromEnv();
    if (!validators.length) return null;
    if (!this._cosignerKey || !this._cosignerKey.private) return null;
    const pk = this._cosignerKey.pubkey ? String(this._cosignerKey.pubkey).trim() : null;
    if (!pk || !validators.includes(pk)) return null;

    if (signRequest.epoch && !this._federationEpochMatchesLocalDigests(signRequest.epoch)) {
      console.warn('[HUB:BEACON] Refusing to auto-sign epoch: local digests diverge');
      return null;
    }

    const gate = this._federationValidatorSignGate(signRequest.epoch || null);
    if (!gate.ok) {
      console.warn('[HUB:BEACON] Refusing to auto-sign epoch: validator gate:', gate.error);
      return null;
    }

    const adopted = await this.beacon.adoptFederationSignRequest(signRequest);
    if (!adopted.ok) {
      console.warn('[HUB:BEACON] adoptFederationSignRequest:', adopted.error);
      return null;
    }

    const signed = await this.beacon.signPendingFederationRoundAsLocalValidator(signRequest.commitmentDigest);
    if (!signed.ok) {
      // Already contributed / not a validator is fine.
      if (signed.error && !/not a federation validator|unknown pending/i.test(signed.error)) {
        console.warn('[HUB:BEACON] auto-sign:', signed.error);
      }
      return null;
    }
    if (signed.response) this._broadcastFederationSignMessage(signed.response);
    return signed.submit || null;
  }

  /**
   * Ingest a peer FederationSignRequest: verify digests, adopt, auto-sign, accumulate.
   * @param {object} ev
   * @returns {Promise<void>}
   * @private
   */
  async _ingestFederationSignRequestFromPeer (ev = {}) {
    const request = (ev && ev.request) || ev || {};
    if (!request.commitmentDigest || !request.epoch) return;
    if (!this._federationEpochMatchesLocalDigests(request.epoch)) {
      if (this.settings && this.settings.debug) {
        console.debug('[HUB:BEACON] Ignoring peer FederationSignRequest (digest mismatch)');
      }
      return;
    }
    await this._maybeAutoSignFederationEpoch(request);
  }

  /**
   * Ingest a peer FederationSignResponse into local signature accumulation.
   * @param {object} ev
   * @returns {Promise<object|null>}
   * @private
   */
  async _ingestFederationSignResponseFromPeer (ev = {}) {
    if (!this.beacon || typeof this.beacon.submitFederationEpochSignature !== 'function') return null;
    const body = (ev && ev.response) || ev || {};
    const parsed = beaconFederationSigning.parseSignResponse(body);
    if (!parsed.ok) return null;
    return this.beacon.submitFederationEpochSignature(
      parsed.commitmentDigest,
      parsed.pubkey,
      parsed.signature
    );
  }

  _ensureTrackedContracts () {
    if (!this._trackedApplicationContracts) {
      this._trackedApplicationContracts = trackedApplicationContracts.loadState(this.fs);
    }
    return this._trackedApplicationContracts;
  }

  _getTrackedContractsSummary () {
    return trackedApplicationContracts.summarize(this._ensureTrackedContracts());
  }

  async _persistTrackedContracts () {
    const state = this._ensureTrackedContracts();
    await trackedApplicationContracts.persistState(this.fs, state);
    return state;
  }

  _broadcastTrackedContractsEvent (type, object) {
    try {
      if (typeof this.http.broadcast !== 'function') return;
      const payload = JSON.stringify({ type, object: object || {} });
      const msg = Message.fromVector(['GenericMessage', payload]);
      if (this._fabricKey) msg.signWithKey(this._fabricKey);
      this.http.broadcast(msg);
    } catch (err) {
      if (this.settings && this.settings.debug) {
        console.warn('[HUB] tracked contracts broadcast failed:', err && err.message ? err.message : err);
      }
    }
  }

  /**
   * Best-effort Bitcoin tip for ARC bitcoinAnchor on tracked contracts.
   * @returns {Promise<{ blockHash: string|null, height: number|null }>}
   */
  async _bitcoinTipForArc () {
    const out = { blockHash: null, height: null };
    const bitcoin = this.bitcoin;
    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') return out;
    try {
      const [hash, height] = await Promise.all([
        bitcoin._makeRPCRequest('getbestblockhash', []),
        bitcoin._makeRPCRequest('getblockcount', [])
      ]);
      if (hash) out.blockHash = String(hash).toLowerCase();
      if (height != null && Number.isFinite(Number(height))) out.height = Number(height);
    } catch (_) {
      /* tip optional when bitcoind down */
    }
    return out;
  }

  /**
   * Ingest CONTRACT_PUBLISH into the pending tracked-application-contract queue.
   * @param {{ contract: (string|undefined), object: (object|undefined), signer: (string|null|undefined), origin: (object|undefined)}} ev
   */
  async _recordTrackedContractPublish (ev = {}) {
    const contractId = ev && ev.contract ? String(ev.contract) : null;
    if (!contractId) return null;
    const state = this._ensureTrackedContracts();
    const originName = ev.origin && (ev.origin.name || ev.origin.id) ? String(ev.origin.name || ev.origin.id) : null;
    const tip = await this._bitcoinTipForArc();
    const network = (this.settings && this.settings.bitcoin && this.settings.bitcoin.network)
      || (this.bitcoin && this.bitcoin.settings && this.bitcoin.settings.network)
      || null;
    const result = trackedApplicationContracts.recordPublish(state, {
      contractId,
      definition: ev.object || {},
      signer: ev.signer || null,
      origin: originName,
      bitcoinBlockHash: tip.blockHash,
      bitcoinHeight: tip.height,
      network
    });
    await this._persistTrackedContracts();
    if (result.status === 'pending') {
      this._broadcastTrackedContractsEvent('TrackedApplicationContractPublish', result.entry);
    }
    return result;
  }

  /**
   * Opaque CONTRACT_MESSAGE queue store (Filesystem-backed).
   * Does not open sealed content — hex only.
   * @returns {{ get: Function, put: Function, listContractIds: Function }|null}
   */
  _ensureContractMessageQueueStore () {
    if (this._contractMessageQueueStore) return this._contractMessageQueueStore;
    if (!this.fs || typeof this.fs.readFile !== 'function' || typeof this.fs.publish !== 'function') {
      return null;
    }
    try {
      this._contractMessageQueueStore = contractMessageQueue.createFilesystemStore(this.fs, {
        flushMs: CONTRACT_MESSAGE_QUEUE_FLUSH_MS
      });
    } catch (err) {
      if (this.settings && this.settings.debug) {
        console.error('[HUB] contract message queue store unavailable:', err && err.message ? err.message : err);
      }
      return null;
    }
    return this._contractMessageQueueStore;
  }

  /**
   * Persist opaque AMP bytes from a Peer `contract:message` event.
   * @param {object} ev
   * @returns {object|null}
   */
  _enqueueOpaqueContractMessage (ev = {}) {
    const contract = ev && ev.contract ? String(ev.contract) : null;
    if (!contract) return null;
    const store = this._ensureContractMessageQueueStore();
    if (!store) return null;
    let buffer = null;
    if (ev.messageHex && typeof ev.messageHex === 'string') {
      buffer = ev.messageHex;
    } else if (ev.wireMessage && typeof ev.wireMessage.toBuffer === 'function') {
      buffer = ev.wireMessage.toBuffer();
    }
    if (!buffer) return null;
    const body = (ev && ev.object) || {};
    const result = contractMessageQueue.enqueue(store, contract, buffer, {
      origin: 'mesh',
      type: body.type || body['@type'] || null,
      author: ev.signer || null
    });
    if (result && result.accepted) {
      this._contractNamespaces = this._contractNamespaces || new Set();
      this._contractNamespaces.add(contract);
      const senderAddress = ev.origin && ev.origin.name ? String(ev.origin.name) : null;
      const senderMailbox = contractMessageQueue.mailboxKey(this._fabricIdForConnection(senderAddress));
      if (senderMailbox && result.entry) {
        contractMessageQueue.markDelivered(store, contract, result.entry.hash, senderMailbox);
      }
    }
    return result;
  }

  /**
   * Fabric id the session handshake bound to a live connection.
   * @param {string} address connection `host:port`
   * @returns {string|null}
   */
  _fabricIdForConnection (address) {
    if (!address || !this.agent) return null;
    const key = String(address);
    const mapped = this.agent._addressToId && this.agent._addressToId[key];
    if (mapped) return String(mapped);
    const peer = this.agent.peers && this.agent.peers[key];
    return peer && peer.id ? String(peer.id) : null;
  }

  /**
   * Live connections bound to one Fabric id, connections this Hub dialed first.
   * @param {string} fabricId
   * @returns {string[]}
   */
  _connectionsForFabricId (fabricId) {
    if (!fabricId || !this.agent || !this.agent.connections) return [];
    const want = String(fabricId);
    const dialed = this.agent._outboundDialTargets;
    const isDialed = (addr) => (dialed && typeof dialed.has === 'function' && dialed.has(addr) ? 1 : 0);
    return Object.keys(this.agent.connections)
      .filter((addr) => this._fabricIdForConnection(addr) === want)
      .sort((a, b) => isDialed(b) - isDialed(a));
  }

  /**
   * Drain a connection's mailbox once its session has named the peer.
   * @param {string} address
   * @returns {object|null} the drain result, or null when skipped
   */
  _drainMailboxForConnection (address) {
    if (!address) return null;
    const key = String(address);
    this._mailboxDrainedConnections = this._mailboxDrainedConnections || new Set();
    if (this._mailboxDrainedConnections.has(key) || !this._fabricIdForConnection(key)) return null;
    this._mailboxDrainedConnections.add(key);
    this._stopConnectionIdentityWatch(key);
    try {
      const drain = this._drainContractMessageQueueToPeer(key);
      if (drain && drain.delivered && this.settings && this.settings.debug) {
        console.debug('[HUB:QUEUE] drained', drain.delivered, 'frames across', drain.contracts, 'contracts →', drain.peerId, 'via', key);
      }
      return drain;
    } catch (err) {
      if (this.settings && this.settings.debug) {
        console.error('[HUB:QUEUE] drain on session failed:', err && err.message ? err.message : err);
      }
      return null;
    }
  }

  /**
   * Fallback for a core Peer without `peer:session`: wait for the handshake to
   * bind the connection's identity, then drain its mailbox.
   * @param {string} address
   */
  _watchConnectionIdentity (address) {
    if (!address) return;
    const key = String(address);
    this._connectionIdentityWatches = this._connectionIdentityWatches || new Map();
    if (this._connectionIdentityWatches.has(key)) return;
    this._drainMailboxForConnection(key);
    if (this._mailboxDrainedConnections && this._mailboxDrainedConnections.has(key)) return;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const open = this.agent && this.agent.connections && this.agent.connections[key];
      if (!open || Date.now() - startedAt >= MAILBOX_IDENTITY_WAIT_MS) {
        this._stopConnectionIdentityWatch(key);
        return;
      }
      this._drainMailboxForConnection(key);
    }, MAILBOX_IDENTITY_POLL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this._connectionIdentityWatches.set(key, timer);
  }

  /**
   * Drain each peer's mailbox once its session names it (`peer:session`, or the
   * identity watch on cores without that event).
   */
  _bindContractMailboxEvents () {
    if (this._contractMailboxListeners || !this.agent || typeof this.agent.on !== 'function') return;
    const listeners = {
      'connections:open': (ev) => this._watchConnectionIdentity(ev && (ev.address || ev.id)),
      'peer:session': (ev) => this._drainMailboxForConnection(ev && ev.address),
      'connections:close': (ev) => this._forgetMailboxConnection(ev && (ev.address || ev.name))
    };
    for (const [event, listener] of Object.entries(listeners)) this.agent.on(event, listener);
    this._contractMailboxListeners = listeners;
  }

  _unbindContractMailboxEvents () {
    const listeners = this._contractMailboxListeners;
    if (listeners && this.agent && typeof this.agent.removeListener === 'function') {
      for (const [event, listener] of Object.entries(listeners)) this.agent.removeListener(event, listener);
    }
    this._contractMailboxListeners = null;
    if (this._connectionIdentityWatches) {
      for (const timer of this._connectionIdentityWatches.values()) clearInterval(timer);
      this._connectionIdentityWatches.clear();
    }
  }

  _stopConnectionIdentityWatch (address) {
    const watches = this._connectionIdentityWatches;
    if (!watches || !watches.has(address)) return;
    clearInterval(watches.get(address));
    watches.delete(address);
  }

  _forgetMailboxConnection (address) {
    if (!address) return;
    const key = String(address);
    this._stopConnectionIdentityWatch(key);
    if (this._mailboxDrainedConnections) this._mailboxDrainedConnections.delete(key);
  }

  /**
   * Later-relay: write pending opaque frames to a peer's mailbox over one of
   * its connections. Delivery is tracked per Fabric id; a connection whose
   * session hasn't named the peer gets nothing.
   * @param {string} input connection `host:port` or Fabric id
   * @param {{ limitPerContract: (number|undefined)}} [opts]
   * @returns {{ delivered: number, contracts: number, peerId: (string|undefined), unidentified: (boolean|undefined) }}
   */
  _drainContractMessageQueueToPeer (input, opts = {}) {
    const none = { delivered: 0, contracts: 0 };
    if (!input || !this.agent || !this.agent.connections) return none;
    const value = String(input).trim();
    let address = this.agent.connections[value] ? value : null;
    let fabricId = address ? this._fabricIdForConnection(address) : null;
    if (!address) {
      const byId = this._connectionsForFabricId(value);
      if (byId.length) {
        address = byId[0];
        fabricId = value;
      } else {
        const resolved = this._resolvePeerAddress(value);
        if (resolved && this.agent.connections[resolved]) {
          address = resolved;
          fabricId = this._fabricIdForConnection(resolved);
        }
      }
    }
    if (!address) return none;
    const peerKey = contractMessageQueue.mailboxKey(fabricId);
    if (!peerKey) return Object.assign(none, { unidentified: true });
    const sock = this.agent.connections[address];
    if (!sock || typeof sock._writeFabric !== 'function') return none;
    const store = this._ensureContractMessageQueueStore();
    if (!store) return none;
    const limitPer = Number(opts.limitPerContract) > 0 ? Number(opts.limitPerContract) : 64;
    const contractIds = typeof store.listContractIds === 'function'
      ? store.listContractIds()
      : Array.from(this._contractNamespaces || []);
    let delivered = 0;
    let contracts = 0;
    for (const contractId of contractIds) {
      const pending = contractMessageQueue.pendingForDelivery(store, contractId, peerKey);
      if (!pending.length) continue;
      contracts += 1;
      const slice = pending.slice(0, limitPer);
      for (const entry of slice) {
        try {
          const buf = Buffer.from(String(entry.hex), 'hex');
          if (!buf.length) continue;
          sock._writeFabric(buf);
          contractMessageQueue.markDelivered(store, contractId, entry.hash, peerKey);
          delivered += 1;
        } catch (err) {
          if (this.settings && this.settings.debug) {
            console.error('[HUB] queue drain write failed:', err && err.message ? err.message : err);
          }
        }
      }
    }
    return { delivered, contracts, peerId: fabricId };
  }

  /**
   * Recompute spendAddress / tip anchors for accepted ARCs after network bind.
   * @returns {Promise<{ changed: number, contractIds: string[] }|null>}
   */
  async _reEnrichAcceptedTrackedContracts () {
    try {
      const state = this._ensureTrackedContracts();
      const tip = await this._bitcoinTipForArc();
      const network = (this.settings && this.settings.bitcoin && this.settings.bitcoin.network)
        || (this.bitcoin && this.bitcoin.settings && this.bitcoin.settings.network)
        || null;
      const result = trackedApplicationContracts.reEnrichAccepted(state, {
        bitcoinBlockHash: tip.blockHash,
        bitcoinHeight: tip.height,
        network,
        internalKeyMode: this._federationInternalKeyMode(),
        beaconContractId: this._beaconContractId || undefined
      });
      if (result.changed > 0) {
        await this._persistTrackedContracts();
      }
      return result;
    } catch (err) {
      console.warn(
        '[HUB] reEnrichAcceptedTrackedContracts failed:',
        err && err.message ? err.message : err
      );
      return null;
    }
  }

  /**
   * Publish + accept the native Beacon ARC (fabric-beacon) so Federation authority
   * shares the same CONTRACT_PUBLISH / spend surface as application contracts.
   * Idempotent for a stable validator set; network overlays apply at Accept/re-enrich.
   *
   * @returns {Promise<object|null>}
   */
  async _ensureBeaconNativeContract () {
    const beaconCfg = (this.settings && this.settings.beacon) || {};
    if (beaconCfg.publishNativeContract === false) return null;
    if (!beaconContractDefinition
      || typeof beaconContractDefinition.beaconContractDefinition !== 'function') {
      return null;
    }

    const fp = this._getEffectiveFederationPolicyForDistributedHttp();
    let validators = (fp.validators || []).slice();
    const publisher = this._federationAuthorityPublisher(validators);
    if (!validators.length && publisher) {
      validators = [publisher];
    }
    if (!validators.length) {
      console.warn('[HUB:BEACON] Skipping native Beacon CONTRACT_PUBLISH: no validators or hub key');
      return null;
    }

    const threshold = validators.length
      ? Math.max(1, Math.min(Number(fp.threshold) || 1, validators.length))
      : 1;
    const softPolicy = this._federationAuthoritySoftPolicy();

    let definition;
    let contractId;
    try {
      definition = beaconContractDefinition.beaconContractDefinition({
        validators,
        threshold,
        publisher: publisher || validators[0],
        csvBlocks: softPolicy.csvBlocks,
        softMode: softPolicy.softMode
      });
      contractId = beaconContractDefinition.beaconContractId(definition);
    } catch (err) {
      console.warn(
        '[HUB:BEACON] native contract definition failed:',
        err && err.message ? err.message : err
      );
      return null;
    }

    this._beaconContractId = contractId;
    const tip = await this._bitcoinTipForArc();
    const network = (this.settings && this.settings.bitcoin && this.settings.bitcoin.network)
      || (this.bitcoin && this.bitcoin.settings && this.bitcoin.settings.network)
      || null;
    const state = this._ensureTrackedContracts();
    const defDigest = trackedApplicationContracts.definitionDigestOf(definition);
    const existing = state.accepted[contractId] || state.pending[contractId];

    if (existing && existing.definitionDigest === defDigest && state.accepted[contractId]) {
      trackedApplicationContracts.reEnrichAccepted(state, {
        bitcoinBlockHash: tip.blockHash,
        bitcoinHeight: tip.height,
        network,
        internalKeyMode: this._federationInternalKeyMode(),
        beaconContractId: this._beaconContractId || contractId
      });
      await this._persistTrackedContracts();
      return {
        status: 'unchanged',
        contractId,
        entry: state.accepted[contractId],
        redeploy: typeof beaconContractDefinition.beaconRedeploySteps === 'function'
          ? beaconContractDefinition.beaconRedeploySteps()
          : null
      };
    }

    const recorded = trackedApplicationContracts.recordPublish(state, {
      contractId,
      definition,
      signer: publisher,
      origin: 'hub-beacon',
      bitcoinBlockHash: tip.blockHash,
      bitcoinHeight: tip.height,
      network,
      internalKeyMode: this._federationInternalKeyMode(),
      beaconContractId: contractId
    });
    if (recorded.status === 'pending') {
      this._broadcastTrackedContractsEvent('TrackedApplicationContractPublish', recorded.entry);
    }

    const entry = trackedApplicationContracts.acceptContract(state, contractId, {
      acceptedBy: (this.agent && this.agent.identity && this.agent.identity.id) || publisher || 'hub',
      bitcoinBlockHash: tip.blockHash,
      bitcoinHeight: tip.height,
      network,
      internalKeyMode: this._federationInternalKeyMode(),
      beaconContractId: contractId
    });

    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    try {
      const provisioned = await contractStatechains.provisionAcceptedContract(
        this.fs,
        this._sidechainState,
        {
          contractId,
          name: entry.name || beaconContractDefinition.BEACON_CONTRACT_NAME || 'fabric-beacon',
          parentContractId: null
        },
        this._getSidechainPathPolicy()
      );
      if (provisioned.ok && provisioned.parentState) {
        this._sidechainState = provisioned.parentState;
        if (provisioned.head && provisioned.head.stateDigest) {
          trackedApplicationContracts.updateContractStateDigest(
            state,
            contractId,
            provisioned.head.stateDigest
          );
        }
      }
    } catch (err) {
      console.warn(
        '[HUB:BEACON] native contract statechain provision failed:',
        err && err.message ? err.message : err
      );
    }

    this._syncTrackedContractDigestsFromSidechainUnlocked();
    await this._persistTrackedContracts();
    this._broadcastTrackedContractsEvent('TrackedApplicationContractAccepted', entry);
    console.log(
      '[HUB:BEACON] Native Beacon ARC accepted:',
      String(contractId).slice(0, 16) + '…',
      network ? `(network=${network})` : ''
    );
    return {
      status: 'accepted',
      contractId,
      entry,
      redeploy: typeof beaconContractDefinition.beaconRedeploySteps === 'function'
        ? beaconContractDefinition.beaconRedeploySteps()
        : null
    };
  }

  /**
   * Admin tokens are signed by the Hub identity key (`m/44'/F'/0'/0/0` of
   * `FABRIC_XPRV` on the Hub's network — the Peer's identity), never the root.
   * @param {string} token
   * @returns {boolean}
   */
  _verifyOperatorAdminToken (token) {
    const t = String(token || '').trim();
    if (!t) return false;
    if (this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(t)) {
      return true;
    }
    return isOperatorAdminToken(t, [this._fabricKey]);
  }

  /**
   * Whether a JSON-RPC caller may use operator-only methods: an admin token in any object
   * param (`adminToken` or `token`), or a same-origin / non-browser HTTP call over loopback
   * ({@link Hub#_isLocalRpcRequest}). WebSocket calls are never local and need the token.
   * @param {Array} params JSON-RPC params
   * @returns {boolean}
   */
  _rpcCallerIsOperator (params) {
    const list = Array.isArray(params) ? params : [params];
    for (const p of list) {
      if (p && typeof p === 'object' && this._verifyOperatorAdminToken(p.adminToken || p.token)) return true;
    }
    const local = _rpcHttpLocalStore.getStore();
    return !!(local && local.isLocal === true);
  }

  async _acceptTrackedApplicationContract (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    const token = String(req.adminToken || req.token || '').trim();
    if (!token) {
      return { status: 'error', message: 'adminToken required' };
    }
    if (!this._verifyOperatorAdminToken(token)) {
      return { status: 'error', message: 'adminToken invalid' };
    }
    const contractId = req.contractId != null ? String(req.contractId).trim() : '';
    if (!contractId) return { status: 'error', message: 'contractId required' };
    try {
      const state = this._ensureTrackedContracts();
      const pending = state.pending && state.pending[contractId] ? state.pending[contractId] : null;
      const acceptedExisting = state.accepted && state.accepted[contractId] ? state.accepted[contractId] : null;
      const publishEntry = pending || acceptedExisting;
      if (publishEntry && publishEntry.definition && publishEntry.signer) {
        const authorized = Contract.publishSignerAuthorized(
          publishEntry.definition,
          publishEntry.signer
        );
        if (!authorized) {
          return {
            status: 'error',
            message: 'pending publish signer is not listed in contract authority set'
          };
        }
      }
      const tip = await this._bitcoinTipForArc();
      const network = (this.settings && this.settings.bitcoin && this.settings.bitcoin.network)
        || (this.bitcoin && this.bitcoin.settings && this.bitcoin.settings.network)
        || null;
      // Do not mutate publishEntry.definition (definitionDigest/stateDigest stay aligned).
      // Accept-time federation path policy comes from `_getContractSidechainPathPolicy`.
      const entry = trackedApplicationContracts.acceptContract(state, contractId, {
        acceptedBy: (this.agent && this.agent.identity && this.agent.identity.id) || null,
        bitcoinBlockHash: tip.blockHash,
        bitcoinHeight: tip.height,
        network
      });

      // ADR-001: provision contract Statechain + seal head into Hub `/namespaces/<id>`.
      const parentContractId = entry.definition && entry.definition.parentContract
        ? String(entry.definition.parentContract)
        : null;
      if (!this._sidechainState) {
        this._sidechainState = sidechainState.loadState(this.fs);
      }
      const provisioned = await contractStatechains.provisionAcceptedContract(
        this.fs,
        this._sidechainState,
        {
          contractId,
          name: entry.name || null,
          parentContractId
        },
        this._getSidechainPathPolicy()
      );
      if (provisioned.ok && provisioned.parentState) {
        this._sidechainState = provisioned.parentState;
        if (provisioned.head && provisioned.head.stateDigest) {
          trackedApplicationContracts.updateContractStateDigest(
            state,
            contractId,
            provisioned.head.stateDigest
          );
        }
      } else if (!provisioned.ok) {
        console.warn('[HUB] contract statechain provision:', provisioned.error || 'failed');
      }

      this._syncTrackedContractDigestsFromSidechainUnlocked();
      await this._persistTrackedContracts();
      this._broadcastTrackedContractsEvent('TrackedApplicationContractAccepted', entry);
      return {
        status: 'success',
        type: 'AcceptTrackedApplicationContractResult',
        contract: entry,
        contractSidechain: provisioned.ok
          ? {
            paths: provisioned.contractChain && provisioned.contractChain.paths,
            head: provisioned.head || null
          }
          : null,
        stateRoot: state.stateRoot,
        summary: trackedApplicationContracts.summarize(state)
      };
    } catch (err) {
      if (err && err.code === 'NOT_FOUND') {
        return { status: 'error', message: 'unknown contract publish' };
      }
      return { status: 'error', message: err && err.message ? err.message : String(err) };
    }
  }

  async _rejectTrackedApplicationContract (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    const token = String(req.adminToken || req.token || '').trim();
    if (!token) {
      return { status: 'error', message: 'adminToken required' };
    }
    if (!this._verifyOperatorAdminToken(token)) {
      return { status: 'error', message: 'adminToken invalid' };
    }
    const contractId = req.contractId != null ? String(req.contractId).trim() : '';
    if (!contractId) return { status: 'error', message: 'contractId required' };
    try {
      const state = this._ensureTrackedContracts();
      const result = trackedApplicationContracts.rejectContract(state, contractId, {
        rejectedBy: (this.agent && this.agent.identity && this.agent.identity.id) || null
      });
      await this._persistTrackedContracts();
      this._broadcastTrackedContractsEvent('TrackedApplicationContractRejected', result);
      return {
        status: 'success',
        type: 'RejectTrackedApplicationContractResult',
        ...result,
        stateRoot: state.stateRoot,
        summary: trackedApplicationContracts.summarize(state)
      };
    } catch (err) {
      if (err && err.code === 'NOT_FOUND') {
        return { status: 'error', message: 'unknown contract publish' };
      }
      return { status: 'error', message: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * When sidechain app payloads change (e.g. `/services/rsi` or `/namespaces/<id>`),
   * refresh matching accepted contract state digests so the next Beacon epoch seals
   * the new contracts root (ADR-001).
   */
  _syncTrackedContractDigestsFromSidechainUnlocked () {
    const state = this._ensureTrackedContracts();
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    const content = (this._sidechainState && this._sidechainState.content) || {};
    let changed = false;

    const namespaces = content.namespaces && typeof content.namespaces === 'object'
      ? content.namespaces
      : {};
    for (const id of Object.keys(state.accepted || {})) {
      const head = namespaces[id];
      if (head && head.stateDigest) {
        const updated = trackedApplicationContracts.updateContractStateDigest(
          state,
          id,
          String(head.stateDigest)
        );
        if (updated) changed = true;
      }
    }

    // RSI service snapshot under `/services/rsi` (RFC6902 → content.services.rsi).
    const services = content.services && typeof content.services === 'object'
      ? content.services
      : {};
    const rsi = services.rsi;
    if (rsi && typeof rsi === 'object') {
      const digest = rsi.digest != null ? String(rsi.digest) : null;
      const rsiContractId = rsi.contractId != null ? String(rsi.contractId) : null;
      for (const id of Object.keys(state.accepted || {})) {
        const match = rsiContractId && id === rsiContractId;
        if (!match || !digest) continue;
        const updated = trackedApplicationContracts.updateContractStateDigest(state, id, digest);
        if (updated) changed = true;
      }
    }
    return changed;
  }

  async _syncTrackedContractDigestsFromSidechain () {
    const changed = this._syncTrackedContractDigestsFromSidechainUnlocked();
    if (changed) await this._persistTrackedContracts();
    return changed;
  }

  /**
   * Authorize a sidechain patch proposal (global or contract namespace).
   * @param {{ validators: string[], threshold: number, federationWitness: *, adminToken: *, msgBuf: Buffer }} auth
   * @returns {{ ok: true }|{ status: 'error', message: string }}
   * @private
   */
  _authorizeSidechainPatchProposal (auth) {
    const validators = auth.validators || [];
    const threshold = auth.threshold;
    const federationWitness = auth.federationWitness || null;
    const adminToken = auth.adminToken;
    const msgBuf = auth.msgBuf;
    if (validators.length > 0) {
      if (!federationWitness) {
        return {
          status: 'error',
          message: 'federationWitness required (federation validators configured; admin token not accepted)'
        };
      }
      const ok = DistributedExecution.verifyFederationWitnessOnMessage(
        msgBuf,
        federationWitness,
        validators,
        threshold,
        undefined,
        require('@fabric/core/types/key').TAGS.SIDECHAIN_STATE
      );
      if (!ok) {
        return { status: 'error', message: 'federationWitness invalid or insufficient' };
      }
      return { ok: true };
    }
    if (!this.setup.verifyAdminToken(adminToken)) {
      return { status: 'error', message: 'adminToken required (no federation validators configured)' };
    }
    return { ok: true };
  }

  /**
   * Contract Statechain head for an accepted CONTRACT_PUBLISH namespace (ADR-001).
   * @param {{ contractId: (string|undefined)}} params
   */
  _getContractSidechainStateJson (params = {}) {
    const contractId = params.contractId != null ? String(params.contractId).trim() : '';
    if (!contractId) return { status: 'error', message: 'contractId required' };
    const tracked = this._ensureTrackedContracts();
    if (!tracked.accepted || !tracked.accepted[contractId]) {
      return { status: 'error', message: 'contract not accepted into Beacon-tracked set' };
    }
    try {
      const paths = sidechainState.storePathsForContract(contractId);
      const state = sidechainState.loadStateAt(this.fs, paths.state);
      const head = sidechainState.namespaceHeadFromState(contractId, state, {
        name: tracked.accepted[contractId].name || null,
        parentContractId: tracked.accepted[contractId].definition &&
          tracked.accepted[contractId].definition.parentContract
          ? String(tracked.accepted[contractId].definition.parentContract)
          : null
      });
      return {
        type: 'ContractSidechainState',
        contractId,
        paths,
        clock: state.clock,
        stateDigest: head.stateDigest,
        content: state.content || {},
        head,
        parentSealPath: sidechainState.parentSealPath(contractId)
      };
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }
  }

  /**
   * Application contract view for `GET /contracts/:id`: the tracked
   * CONTRACT_PUBLISH entry (pending or accepted), its Statechain head when
   * accepted, the root-journal patches that sealed it under
   * `/namespaces/<id>`, the opaque CONTRACT_MESSAGE queue (no frame bytes),
   * and the log entries that name it. Null when the id is not tracked.
   * @param {string} contractId
   * @returns {(Object|null)}
   */
  _applicationContractJson (contractId) {
    const id = contractId != null ? String(contractId).trim() : '';
    if (!id) return null;
    const summary = this._getTrackedContractsSummary();
    const tracked = (summary.accepted || []).find((e) => e.contractId === id) ||
      (summary.pending || []).find((e) => e.contractId === id) || null;
    if (!tracked) return null;
    let sidechain = null;
    if (tracked.status === 'accepted') {
      const state = this._getContractSidechainStateJson({ contractId: id });
      if (state && state.type === 'ContractSidechainState') sidechain = state;
    }
    let seals = [];
    try {
      const seal = sidechainState.parentSealPath(id);
      const journal = sidechainState.summarizeJournal(this.fs, { limit: 500, includePatches: true });
      const touches = (p) => p && (p.path === seal || String(p.path).startsWith(`${seal}/`) ||
        (p.path === '/namespaces' && p.value && typeof p.value === 'object' && Object.prototype.hasOwnProperty.call(p.value, id)));
      seals = (journal.entries || [])
        .filter((row) => (row.patches || []).some(touches))
        .map(({ patches, ...row }) => row);
    } catch (_) {
      seals = [];
    }
    let queue = { count: 0, entries: [] };
    try {
      const store = this._ensureContractMessageQueueStore();
      if (store) {
        const rows = contractMessageQueue.listQueuedMessages(store, id, { limit: 100 });
        queue = {
          count: rows.length,
          entries: rows.slice().reverse().map((e) => ({
            hash: e.hash,
            type: e.type || null,
            author: e.author || null,
            origin: e.origin || null,
            enqueuedAt: e.enqueuedAt || null,
            delivered: e.deliveredTo && typeof e.deliveredTo === 'object' ? Object.keys(e.deliveredTo).length : 0
          }))
        };
      }
    } catch (_) {
      queue = { count: 0, entries: [] };
    }
    const messages = fabricMessageView.filterMessages(this._getFabricMessages(), { contract: id, limit: 50 }).messages;
    return { contractId: id, status: tracked.status, tracked, sidechain, seals, queue, messages };
  }

  /**
   * Patch a contract-namespace Statechain, then seal its head into Hub `/namespaces/<id>`.
   * Auth: same as root sidechain (federation witness or admin token).
   */
  async _submitContractSidechainStatePatch (params = {}) {
    const run = this._sidechainSerialize || ((fn) => fn());
    return run(() => this._submitContractSidechainStatePatchUnlocked(params));
  }

  async _submitContractSidechainStatePatchUnlocked (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    const contractId = req.contractId != null ? String(req.contractId).trim() : '';
    if (!contractId) return { status: 'error', message: 'contractId required' };
    const tracked = this._ensureTrackedContracts();
    if (!tracked.accepted || !tracked.accepted[contractId]) {
      return { status: 'error', message: 'contract not accepted into Beacon-tracked set' };
    }

    const patches = req.patches;
    if (!Array.isArray(patches) || !patches.length) {
      return { status: 'error', message: 'patches required' };
    }

    const validators = this._distributedFederationValidatorsFromEnv();
    const threshold = this._distributedFederationThresholdEffective();
    const federationWitness = req.federationWitness || null;
    const adminToken = req.adminToken || req.token;

    // Authorize using a commitment over contract Statechain patch (same string shape as root).
    const paths = sidechainState.storePathsForContract(contractId);
    const contractState = sidechainState.loadStateAt(this.fs, paths.state);
    const basisClock = req.basisClock != null ? Number(req.basisClock) : Number(contractState.clock) || 0;
    if (basisClock !== (Number(contractState.clock) || 0)) {
      return { status: 'error', message: `basisClock mismatch (have ${contractState.clock})` };
    }
    const basisDigest = sidechainState.stateDigest(contractState);
    const proposal = { basisClock, basisDigest, patches };
    const msgBuf = Buffer.from(sidechainState.signingStringForSidechainStatePatch(proposal), 'utf8');
    const auth = this._authorizeSidechainPatchProposal({
      validators,
      threshold,
      federationWitness,
      adminToken,
      msgBuf
    });
    if (auth.status === 'error') return auth;

    const ledgerCheck = Federation.validateLedgerPatch(patches);
    if (!ledgerCheck.ok) {
      return { status: 'error', message: ledgerCheck.error || 'federationReserve patch rejected' };
    }

    const contractPolicy = this._getContractSidechainPathPolicy(tracked.accepted[contractId]);
    const applied = await contractStatechains.applyPatchesToContractStatechain(
      this.fs,
      contractId,
      patches,
      contractPolicy
    );
    if (!applied.ok) {
      return { status: 'error', message: applied.error || 'contract statechain patch failed' };
    }

    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    const entry = tracked.accepted[contractId];
    const sealed = await contractStatechains.sealNamespaceHeadIntoParent(
      this.fs,
      this._sidechainState,
      contractId,
      {
        name: entry.name || null,
        parentContractId: entry.definition && entry.definition.parentContract
          ? String(entry.definition.parentContract)
          : null
      },
      this._getSidechainPathPolicy()
    );
    if (sealed.ok && sealed.parentState) {
      this._sidechainState = sealed.parentState;
    }
    if (applied.head && applied.head.stateDigest) {
      trackedApplicationContracts.updateContractStateDigest(tracked, contractId, applied.head.stateDigest);
      await this._persistTrackedContracts();
    }

    return {
      status: 'success',
      type: 'SubmitContractSidechainStatePatchResult',
      contractId,
      clock: applied.state.clock,
      stateDigest: applied.newDigest,
      head: applied.head,
      parentSeal: sealed.ok ? sealed.head : null,
      parentStateDigest: sealed.ok && sealed.parentState
        ? sidechainState.stateDigest(sealed.parentState)
        : null
    };
  }

  /**
   * Apply JSON Patch to sidechain `content` after federation witness or admin token.
   * Serialized with other statechain mutations; appends journal entry for unsealed recovery.
   * @param {object} params
   * @returns {Promise<object>}
   */
  async _submitSidechainStatePatch (params = {}) {
    const run = this._sidechainSerialize || ((fn) => fn());
    return run(() => this._submitSidechainStatePatchUnlocked(params));
  }

  /**
   * Apply sidechain patches from a trusted Hub-internal caller (no admin /
   * federation check). Used by application aggregators (e.g. RSI service on
   * goon.vc) before Beacon epochs seal `payload.sidechain` + SNAPSHOTS.
   * @param {object[]} patches RFC6902 ops on `content`
   * @returns {Promise<object>}
   */
  async _applySidechainPatchesTrusted (patches) {
    const run = this._sidechainSerialize || ((fn) => fn());
    return run(() => this._applySidechainPatchesTrustedUnlocked(patches));
  }

  async _applySidechainPatchesTrustedUnlocked (patches) {
    if (!this._allowTrustedSidechainPatch()) {
      console.warn('[HUB:SIDECHAIN] Trusted sidechain apply rejected (set FABRIC_SIDECHAIN_TRUSTED_PATCH=1 for regtest/playnet)');
      return {
        status: 'error',
        message: 'trusted sidechain apply disabled (federation witness required; set FABRIC_SIDECHAIN_TRUSTED_PATCH=1 for regtest/playnet only)'
      };
    }
    if (!Array.isArray(patches) || !patches.length) {
      return { status: 'error', message: 'patches required' };
    }
    const ledgerCheckTrusted = Federation.validateLedgerPatch(patches);
    if (!ledgerCheckTrusted.ok) {
      return { status: 'error', message: ledgerCheckTrusted.error || 'federationReserve patch rejected' };
    }
    const policy = this._getSidechainPathPolicy();
    const state = this._sidechainState || sidechainState.loadState(this.fs);
    const basisClock = Number(state.clock) || 0;
    const basisDigest = sidechainState.stateDigest(state);
    const proposal = { basisClock, basisDigest, patches };

    const applied = sidechainState.applyPatchesToState(state, patches, policy);
    if (!applied.ok) {
      return { status: 'error', message: applied.error || 'patch failed' };
    }

    this._sidechainState = applied.state;
    try {
      await sidechainState.persistState(this.fs, this._sidechainState);
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }

    const patchDigest = sidechainState.patchCommitmentDigestHex(proposal);
    try {
      sidechainState.appendJournalEntrySync(this.fs, {
        basisClock,
        clock: this._sidechainState.clock,
        basisDigest: applied.basisDigest,
        newDigest: applied.newDigest,
        patchDigest,
        patches
      });
    } catch (e) {
      console.warn('[HUB:SIDECHAIN] Journal append failed:', e && e.message ? e.message : e);
    }

    try {
      await this._syncTrackedContractDigestsFromSidechain();
    } catch (e) {
      console.warn('[HUB:CONTRACTS] digest sync after trusted patch failed:', e && e.message ? e.message : e);
    }

    return {
      type: 'ApplySidechainPatchesTrustedResult',
      clock: this._sidechainState.clock,
      stateDigest: sidechainState.stateDigest(this._sidechainState),
      patchDigest,
      content: this._sidechainState.content
    };
  }

  /**
   * Ingest a SIDECHAIN_STATE_PATCH from the Fabric Peer mesh.
   * @param {Object} [ev]
   * @param {Object} [ev.proposal]
   * @param {?Object} [ev.federationWitness]
   * @returns {Promise<object|null>}
   */
  async _ingestSidechainPatchFromPeer (ev = {}) {
    const proposal = ev && ev.proposal ? ev.proposal : null;
    if (!proposal || !Array.isArray(proposal.patches) || !proposal.patches.length) return null;
    const run = this._sidechainSerialize || ((fn) => fn());
    return run(() => this._submitSidechainStatePatchUnlocked({
      patches: proposal.patches,
      basisClock: proposal.basisClock,
      federationWitness: (ev && ev.federationWitness) || proposal.federationWitness || null
    }));
  }

  async _submitSidechainStatePatchUnlocked (params = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    const patches = req.patches;
    const basisClock = req.basisClock != null ? Number(req.basisClock) : NaN;
    const federationWitness = req.federationWitness || null;
    const adminToken = req.adminToken || req.token;
    const policy = this._getSidechainPathPolicy();

    const validators = this._distributedFederationValidatorsFromEnv();
    const threshold = this._distributedFederationThresholdEffective();

    if (!Array.isArray(patches) || !patches.length) {
      return { status: 'error', message: 'patches required' };
    }
    if (!Number.isFinite(basisClock)) {
      return { status: 'error', message: 'basisClock required' };
    }

    const state = this._sidechainState || sidechainState.loadState(this.fs);
    if (basisClock !== state.clock) {
      return { status: 'error', message: `basisClock mismatch (have ${state.clock})` };
    }

    const basisDigest = sidechainState.stateDigest(state);
    const proposal = { basisClock, basisDigest, patches };
    const msgBuf = Buffer.from(sidechainState.signingStringForSidechainStatePatch(proposal), 'utf8');

    const auth = this._authorizeSidechainPatchProposal({
      validators,
      threshold,
      federationWitness,
      adminToken,
      msgBuf
    });
    if (auth.status === 'error') return auth;

    const ledgerCheck = Federation.validateLedgerPatch(patches);
    if (!ledgerCheck.ok) {
      return { status: 'error', message: ledgerCheck.error || 'federationReserve patch rejected' };
    }

    const applied = sidechainState.applyPatchesToState(state, patches, policy);
    if (!applied.ok) {
      return { status: 'error', message: applied.error || 'patch failed' };
    }

    this._sidechainState = applied.state;
    try {
      await sidechainState.persistState(this.fs, this._sidechainState);
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }

    const patchDigest = sidechainState.patchCommitmentDigestHex(proposal);
    try {
      sidechainState.appendJournalEntrySync(this.fs, {
        basisClock,
        clock: this._sidechainState.clock,
        basisDigest: applied.basisDigest,
        newDigest: applied.newDigest,
        patchDigest,
        patches
      });
    } catch (e) {
      console.warn('[HUB:SIDECHAIN] Journal append failed:', e && e.message ? e.message : e);
    }

    try {
      await this._syncTrackedContractDigestsFromSidechain();
    } catch (e) {
      console.warn('[HUB:CONTRACTS] digest sync after sidechain patch failed:', e && e.message ? e.message : e);
    }

    return {
      type: 'SubmitSidechainStatePatchResult',
      clock: this._sidechainState.clock,
      stateDigest: sidechainState.stateDigest(this._sidechainState),
      patchDigest,
      content: this._sidechainState.content
    };
  }

  /**
   * After Bitcoin reorg: prune sidechain snapshots for dropped beacon epochs and reload `STATE` from the surviving tip snapshot.
   * @param {{ removedBeaconClocks: (number[]|undefined), inclusiveMaxHeight: (number|undefined), sameHeight: (boolean|undefined)}} info
   */
  async _handleBeaconReorgForSidechain (info = {}) {
    const removed = Array.isArray(info.removedBeaconClocks) ? info.removedBeaconClocks : [];
    if (removed.length) {
      sidechainState.pruneSnapshotsForRemovedBeaconClocksSync(this.fs, removed);
      sidechainState.pruneJournalForRemovedBeaconClocksSync(this.fs, removed);
    }

    const b = this.beacon;
    const summary = b && typeof b.getEpochChainSummary === 'function'
      ? b.getEpochChainSummary()
      : { last: null };
    const lastPayload = summary.last && summary.last.payload ? summary.last.payload : null;

    if (!lastPayload || lastPayload.clock == null) {
      this._sidechainState = sidechainState.createInitialState();
      await sidechainState.persistState(this.fs, this._sidechainState);
      return;
    }

    const tipBeaconClock = Number(lastPayload.clock);
    sidechainState.pruneSnapshotsAfterBeaconClockSync(this.fs, tipBeaconClock);

    const resolved = sidechainState.resolveStateForBeaconTip({
      tipPayload: lastPayload,
      snapshot: sidechainState.loadSnapshotForBeaconClock(this.fs, tipBeaconClock),
      loadedState: sidechainState.loadState(this.fs),
      journalEntries: sidechainState.loadJournalDoc(this.fs).entries,
      policy: this._getSidechainPathPolicy(),
      replayUnsealed: true
    });
    if (resolved.warning) {
      console.warn('[HUB:SIDECHAIN] Reorg:', resolved.warning);
    }
    this._sidechainState = resolved.state;
    await sidechainState.persistState(this.fs, resolved.state);
  }

  /**
   * Align in-memory `sidechain/STATE` with the persisted beacon epoch chain tip (snapshots written each epoch).
   * Same restore policy as reorg: snapshot → digest-match → genesis, then replay unsealed journal.
   */
  async _reconcileSidechainToBeaconTip () {
    const b = this.beacon;
    if (!b || typeof b.getEpochChainSummary !== 'function') return;

    const summary = b.getEpochChainSummary();
    const lastPayload = summary.last && summary.last.payload ? summary.last.payload : null;
    if (!lastPayload || lastPayload.clock == null) {
      return;
    }

    const tipBeaconClock = Number(lastPayload.clock);
    const resolved = sidechainState.resolveStateForBeaconTip({
      tipPayload: lastPayload,
      snapshot: sidechainState.loadSnapshotForBeaconClock(this.fs, tipBeaconClock),
      loadedState: this._sidechainState || sidechainState.loadState(this.fs),
      journalEntries: sidechainState.loadJournalDoc(this.fs).entries,
      policy: this._getSidechainPathPolicy(),
      replayUnsealed: true
    });
    if (resolved.warning) {
      console.warn('[HUB:SIDECHAIN] Startup:', resolved.warning);
    }
    this._sidechainState = resolved.state;
    await sidechainState.persistState(this.fs, resolved.state);
  }

  _getDistributedEpochJson () {
    const b = this.beacon;
    if (!b) {
      return { service: 'distributed', beacon: null };
    }
    const summary = typeof b.getEpochChainSummary === 'function'
      ? b.getEpochChainSummary()
      : { length: 0, last: null };
    let lastDigest = null;
    if (summary.last && summary.last.payload) {
      lastDigest = DistributedExecution.epochCommitmentDigestHex(summary.last.payload);
    }
    let contracts = null;
    try {
      contracts = this._getContractsSnapshotForBeacon();
    } catch (_) {
      contracts = null;
    }
    return {
      service: 'distributed',
      beacon: {
        status: b.state && b.state.status,
        clock: b.state && b.state.clock,
        merkleRoot: b.merkleRoot,
        epochCount: summary.length,
        lastCommitmentDigest: lastDigest,
        last: summary.last,
        federation: this._getEffectiveFederationPolicyForDistributedHttp()
      },
      contracts
    };
  }

  async _probeTcpLocalPort (port, host = '127.0.0.1', timeoutMs = 800) {
    const startedAt = Date.now();
    return await new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (ok, error) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch (_) {}
        resolve({
          ok: !!ok,
          host,
          port,
          latencyMs: Date.now() - startedAt,
          error: error ? String(error) : null
        });
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => done(true, null));
      socket.once('timeout', () => done(false, 'timeout'));
      socket.once('error', (err) => done(false, err && err.message ? err.message : String(err)));
      try {
        socket.connect(port, host);
      } catch (err) {
        done(false, err && err.message ? err.message : String(err));
      }
    });
  }

  _buildOperatorProbeTargets () {
    const out = [];
    const add = (name, host, port) => {
      const p = Number(port);
      if (!Number.isFinite(p) || p <= 0) return;
      if (out.some((x) => x.name === name && x.host === host && x.port === p)) return;
      out.push({ name, host, port: p });
    };

    add('hub-http', '127.0.0.1', this.settings && this.settings.http && this.settings.http.port);
    add('fabric-p2p', '127.0.0.1', this.settings && this.settings.port);
    add('bitcoin-rpc', '127.0.0.1', this.settings && this.settings.bitcoin && this.settings.bitcoin.rpcport);
    add('bitcoin-p2p', '127.0.0.1', this.settings && this.settings.bitcoin && this.settings.bitcoin.port);
    add('lightning-rpc', '127.0.0.1', this.settings && this.settings.lightning && this.settings.lightning.rpcport);
    return out;
  }

  async _collectOperatorHealthSnapshot () {
    const now = Date.now();
    const nodeUptimeSec = process.uptime();
    const mem = process.memoryUsage();
    const hostname = os.hostname();
    const platform = `${process.platform}-${process.arch}`;
    const loadAvg = os.loadavg();
    const nowCpu = process.cpuUsage();
    let processCpuPercent = null;
    if (this._operatorCpuSample && this._operatorCpuSample.at > 0) {
      const elapsedUs = Math.max(1, (now - this._operatorCpuSample.at) * 1000);
      const usedUs = Math.max(0, (nowCpu.user - this._operatorCpuSample.user) + (nowCpu.system - this._operatorCpuSample.system));
      const cores = Math.max(1, Number(os.cpus() && os.cpus().length) || 1);
      processCpuPercent = Math.max(0, Math.min(100, (usedUs / elapsedUs / cores) * 100));
    }
    this._operatorCpuSample = { at: now, user: nowCpu.user, system: nowCpu.system };

    const storePath = path.resolve(hubStoreRoot(), this.settings && this.settings.fs && this.settings.fs.path ? this.settings.fs.path : 'stores/hub');
    let disk = {
      path: storePath,
      availableBytes: null,
      totalBytes: null,
      usedBytes: null,
      usedPercent: null,
      estimatedSecondsUntilFull: null,
      estimatedAt: null,
      trendBytesPerSecond: null
    };

    try {
      const stat = await fs.promises.statfs(storePath);
      const bsize = Number(stat.bsize || 0);
      const total = Number(stat.blocks || 0) * bsize;
      const available = Number(stat.bavail || 0) * bsize;
      const used = total > 0 ? Math.max(0, total - available) : null;
      const usedPercent = (total > 0 && used != null) ? (used / total) * 100 : null;

      disk = {
        ...disk,
        availableBytes: available,
        totalBytes: total,
        usedBytes: used,
        usedPercent
      };

      this._operatorHealthSamples.push({ at: now, availableBytes: available });
      if (this._operatorHealthSamples.length > 24) this._operatorHealthSamples.shift();
      const recent = this._operatorHealthSamples.filter((s) => now - s.at <= (6 * 60 * 60 * 1000));
      if (recent.length >= 2) {
        const first = recent[0];
        const last = recent[recent.length - 1];
        const dtSec = Math.max(1, (last.at - first.at) / 1000);
        const delta = Number(first.availableBytes) - Number(last.availableBytes);
        const bytesPerSec = delta / dtSec;
        if (Number.isFinite(bytesPerSec) && bytesPerSec > 1) {
          const etaSec = Math.floor(available / bytesPerSec);
          disk.trendBytesPerSecond = bytesPerSec;
          disk.estimatedSecondsUntilFull = etaSec;
          disk.estimatedAt = new Date(now + (etaSec * 1000)).toISOString();
        }
      }
    } catch (err) {
      disk.error = err && err.message ? err.message : String(err);
    }

    let interfacesRaw = {};
    let interfacesError = null;
    try {
      interfacesRaw = os.networkInterfaces() || {};
    } catch (err) {
      interfacesError = err && err.message ? err.message : String(err);
    }
    const interfaces = Object.keys(interfacesRaw).map((name) => {
      const entries = Array.isArray(interfacesRaw[name]) ? interfacesRaw[name] : [];
      return {
        name,
        addresses: entries
          .filter((a) => a && !a.internal)
          .map((a) => ({ family: a.family, address: a.address, netmask: a.netmask, mac: a.mac }))
      };
    }).filter((x) => Array.isArray(x.addresses) && x.addresses.length > 0);

    let dnsProbe = { ok: false, resolver: 'example.com', error: null, addresses: [] };
    const DNS_PROBE_MS = 3500;
    try {
      const addresses = await Promise.race([
        dns.resolve('example.com'),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('DNS probe timed out')), DNS_PROBE_MS)
        )
      ]);
      dnsProbe = { ok: true, resolver: 'example.com', error: null, addresses: Array.isArray(addresses) ? addresses : [] };
    } catch (err) {
      dnsProbe = {
        ok: false,
        resolver: 'example.com',
        error: err && err.message ? err.message : String(err),
        addresses: []
      };
    }

    const targets = this._buildOperatorProbeTargets();
    const probeResults = await Promise.all(targets.map(async (t) => {
      const r = await this._probeTcpLocalPort(t.port, t.host, 800);
      return { ...t, ...r };
    }));

    return {
      now: new Date(now).toISOString(),
      node: {
        hostname,
        platform,
        pid: process.pid,
        nodeVersion: process.version,
        uptimeSec: nodeUptimeSec,
        memory: {
          rss: Number(mem.rss || 0),
          heapUsed: Number(mem.heapUsed || 0),
          heapTotal: Number(mem.heapTotal || 0),
          external: Number(mem.external || 0)
        },
        loadAverage: loadAvg,
        cpu: {
          cores: Math.max(1, Number(os.cpus() && os.cpus().length) || 1),
          processPercent: processCpuPercent,
          processUsageMicros: {
            user: Number(nowCpu.user || 0),
            system: Number(nowCpu.system || 0)
          }
        }
      },
      disk,
      network: {
        interfaces,
        ...(interfacesError ? { interfacesError } : {}),
        dnsProbe,
        localProbes: probeResults
      }
    };
  }

  async _handleOperatorHealthRequest (req, res) {
    try {
      const body = await this._collectOperatorHealthSnapshot();
      res.status(200).json(body);
    } catch (err) {
      res.status(500).json({
        status: 'error',
        message: err && err.message ? err.message : String(err)
      });
    }
  }

  /**
   * Soft-tier publisher for federation vault + Beacon ARC (hub cosigner key, else first validator).
   * @param {string[]} [validators]
   * @returns {string|null}
   */
  _federationAuthorityPublisher (validators = []) {
    try {
      if (this._cosignerKey && this._cosignerKey.pubkey) {
        return String(this._cosignerKey.pubkey).trim().toLowerCase();
      }
    } catch (_) { /* fall through */ }
    if (validators && validators.length) {
      return String(validators[0]).trim().toLowerCase();
    }
    return null;
  }

  /**
   * Shared CSV / soft-mode knobs for vault + Beacon ARC.
   * @returns {{ csvBlocks: number, softMode: string }}
   */
  _federationAuthoritySoftPolicy () {
    const csvBlocks = Number(
      (this.settings.beacon && this.settings.beacon.csvBlocks)
      || (this.settings.federation && this.settings.federation.csvBlocks)
      || federationVault.DEFAULT_L1_DEPOSIT_MATURITY_BLOCKS
      || 144
    );
    const softMode = (this.settings.federation && this.settings.federation.softMode) || 'publisher';
    return {
      csvBlocks: Number.isFinite(csvBlocks) && csvBlocks > 0 ? csvBlocks : 144,
      softMode: String(softMode).toLowerCase() === 'reduced' ? 'reduced' : 'publisher'
    };
  }

  /**
   * Taproot internal key for federation vault + native Beacon overlay.
   * Defaults to `nums` so historical NUMS UTXOs stay on the displayed address.
   * @returns {string} `nums` | `musig2`
   */
  _federationInternalKeyMode () {
    return federationVault.resolveFederationInternalKeyMode(this.settings || {}, process.env);
  }

  /**
   * Shared vault-builder knobs (CSV / publisher / internal key).
   * @param {string[]} validators
   * @returns {object}
   */
  _federationVaultBuildOpts (validators = []) {
    const softPolicy = this._federationAuthoritySoftPolicy();
    return {
      publisher: this._federationAuthorityPublisher(validators) || validators[0],
      csvBlocks: softPolicy.csvBlocks,
      softMode: softPolicy.softMode,
      internalKeyMode: this._federationInternalKeyMode()
    };
  }

  /**
   * Assert Hub federation vault address matches accepted fabric-beacon ARC spendAddress.
   * @returns {{ ok: boolean, vault: (string|null|undefined), beacon: (string|null|undefined), contractId: (string|null|undefined), code: (string|undefined), message: (string|undefined)}}
   */
  _assertBeaconVaultSpendUnity () {
    const vs = this._buildFederationVaultSummary();
    if (!vs || vs.status === 'no_validators') {
      return { ok: true, code: 'NO_VALIDATORS', vault: null, beacon: null };
    }
    if (!vs || vs.status !== 'ok' || !vs.address) {
      return {
        ok: false,
        code: 'VAULT_UNAVAILABLE',
        vault: null,
        beacon: null,
        message: (vs && vs.message) || 'federation vault unavailable'
      };
    }
    const contractId = this._beaconContractId || null;
    if (!contractId) {
      return {
        ok: false,
        code: 'BEACON_ARC_MISSING',
        vault: vs.address,
        beacon: null,
        contractId: null,
        message: 'fabric-beacon ARC not registered'
      };
    }
    let entry = null;
    try {
      const state = this._ensureTrackedContracts();
      entry = state.accepted[contractId] || null;
    } catch (_) {
      entry = null;
    }
    const beacon = entry && entry.spendAddress ? String(entry.spendAddress) : null;
    if (!beacon) {
      return {
        ok: false,
        code: 'BEACON_SPEND_MISSING',
        vault: vs.address,
        beacon: null,
        contractId,
        message: 'accepted Beacon ARC has no spendAddress overlay'
      };
    }
    if (beacon !== vs.address) {
      return {
        ok: false,
        code: 'SPEND_MISMATCH',
        vault: vs.address,
        beacon,
        contractId,
        message: `vault ${vs.address} !== Beacon ARC ${beacon}`
      };
    }
    return {
      ok: true,
      code: 'OK',
      vault: vs.address,
      beacon,
      contractId,
      spendAddress: vs.address
    };
  }

  /**
   * L1 Taproot vault derived from federation validator list + threshold (deterministic).
   * @returns {object}
   */
  _buildFederationVaultSummary () {
    const fp = this._getEffectiveFederationPolicyForDistributedHttp();
    const validators = (fp.validators || []).map((v) => String(v).trim().toLowerCase()).filter(Boolean).sort();
    const bitcoin = this._getBitcoinService();
    const networkName = (bitcoin && bitcoin.network) ? String(bitcoin.network) : 'mainnet';
    if (!validators.length) {
      return {
        type: 'FederationVaultSummary',
        status: 'no_validators',
        message: 'Configure federation validator pubkeys (Settings → Distributed federation or env) to derive a vault address.',
        network: networkName,
        address: null,
        spendAddress: null,
        policy: null,
        spendPolicy: null
      };
    }
    const threshold = Math.max(1, Math.min(Number(fp.threshold) || 1, validators.length));
    try {
      const vaultOpts = this._federationVaultBuildOpts(validators);
      const built = federationVault.buildFederationVaultFromPolicy({
        validators,
        threshold,
        networkName,
        publisher: vaultOpts.publisher,
        csvBlocks: vaultOpts.csvBlocks,
        softMode: vaultOpts.softMode,
        internalKeyMode: vaultOpts.internalKeyMode
      });
      const soft = built.softTier || null;
      const spendPolicy = built.spendPolicy || {
        publisher: vaultOpts.publisher,
        validators: built.validators || built.validatorsSortedHex || validators,
        threshold: built.threshold,
        csvBlocks: built.csvBlocks != null ? built.csvBlocks : vaultOpts.csvBlocks,
        softMode: vaultOpts.softMode,
        network: networkName,
        internalKeyMode: vaultOpts.internalKeyMode
      };
      return {
        type: 'FederationVaultSummary',
        status: 'ok',
        network: networkName,
        address: built.address,
        spendAddress: built.address,
        scriptPubKeyHex: built.output.toString('hex'),
        tapscriptHex: built.multisigScript.toString('hex'),
        beaconContractId: this._beaconContractId || null,
        leaves: Array.isArray(built.leaves) ? built.leaves : [],
        spendPolicy,
        policy: {
          publisher: spendPolicy.publisher,
          validators: spendPolicy.validators,
          validatorsSortedHex: built.validatorsSortedHex || spendPolicy.validators,
          threshold: spendPolicy.threshold,
          depositMaturityBlocks: built.depositMaturityBlocks != null
            ? built.depositMaturityBlocks
            : spendPolicy.csvBlocks,
          csvBlocks: spendPolicy.csvBlocks,
          softMode: spendPolicy.softMode,
          softTier: soft
            ? {
              id: soft.id,
              threshold: soft.threshold,
              after: soft.after,
              keys: soft.keys
            }
            : null,
          internalKeyHex: built.internalPubkeyHex,
          internalKeyMode: spendPolicy.internalKeyMode || vaultOpts.internalKeyMode,
          scheme: built.scheme || 'taproot-authority-ladder-v1',
          leaves: Array.isArray(built.leaves) ? built.leaves : [],
          notes: 't0-authority: k-of-n validators sign main-chain withdrawals; '
            + `t1-soft unlocks after ~${spendPolicy.csvBlocks} blocks CSV (softer rule). `
            + 'Same address as the accepted fabric-beacon ARC spendAddress when overlays match. '
            + 'internalKeyMode nums keeps historical NUMS UTXOs; musig2 is a new address. '
            + 'Optional hashlock / script leaves change the address when present on policy.'
        },
        endpoints: {
          vault: '/services/distributed/vault',
          utxos: '/services/distributed/vault/utxos'
        },
        rpc: {
          prepareWithdrawalPsbt: 'PrepareFederationVaultWithdrawalPsbt'
        },
        authorityUnity: this._beaconAuthorityUnity || null
      };
    } catch (e) {
      return {
        type: 'FederationVaultSummary',
        status: 'error',
        message: e && e.message ? e.message : String(e),
        network: networkName,
        address: null,
        spendAddress: null,
        policy: null,
        spendPolicy: null
      };
    }
  }

  _handleDistributedVaultRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const body = this._buildFederationVaultSummary();
      res.status(200).json(body);
    });
  }

  _handleDistributedVaultUtxosRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) {
        return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      }
      const summary = this._buildFederationVaultSummary();
      if (!summary.address) {
        return res.status(200).json({
          type: 'FederationVaultUtxos',
          status: summary.status || 'no_address',
          message: summary.message || 'No vault address',
          address: null,
          network: bitcoin.network,
          totalSats: 0,
          utxos: []
        });
      }
      const scanObj = `addr(${summary.address})`;
      let result;
      try {
        result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
      } catch (err) {
        return res.status(500).json({
          status: 'error',
          message: 'scantxoutset failed (txindex / node readiness)',
          details: err && err.message ? err.message : String(err)
        });
      }
      let tipHeight = null;
      try {
        const ch = await bitcoin._makeRPCRequest('getblockchaininfo', []);
        tipHeight = ch && Number.isFinite(Number(ch.blocks)) ? Number(ch.blocks) : null;
      } catch (_) {}
      const mat = federationVault.DEFAULT_L1_DEPOSIT_MATURITY_BLOCKS;
      const raw = (result && Array.isArray(result.unspents)) ? result.unspents : [];
      const utxos = raw.map((u) => {
        const height = u.height != null ? Number(u.height) : null;
        const confs = tipHeight != null && height != null ? Math.max(0, tipHeight - height + 1) : null;
        return {
          txid: u.txid,
          vout: u.vout,
          amount: u.amount,
          amountSats: Math.round(Number(u.amount || 0) * 100000000),
          height,
          confirmations: confs,
          maturedForWithdrawalPolicy: confs != null ? confs >= mat : null,
          depositMaturityBlocks: mat
        };
      });
      const totalBTC = result && typeof result.total_amount === 'number' ? result.total_amount : 0;
      return res.json({
        type: 'FederationVaultUtxos',
        address: summary.address,
        network: bitcoin.network,
        depositMaturityBlocks: mat,
        totalSats: Math.round(totalBTC * 100000000),
        utxos
      });
    });
  }

  _rpcPrepareFederationVaultWithdrawalPsbt (body = {}) {
    const token = String(body.adminToken || body.token || '').trim();
    if (!this.setup.verifyAdminToken(token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return { status: 'error', message: 'Bitcoin service unavailable' };
    const validators = this._distributedFederationValidatorsFromEnv();
    if (!validators.length) {
      return { status: 'error', message: 'No federation validators configured' };
    }
    const threshold = this._distributedFederationThresholdEffective();
    const request = body.withdrawalRequest || body.request || null;
    if (!request || typeof request !== 'object') {
      return {
        status: 'error',
        message: 'withdrawalRequest required (tip-bound ContractWithdrawalRequest with amountSats)'
      };
    }
    const tip = this._federationVaultTipSnapshot(body.tip);
    if (!tip.stateDigest || !tip.bitcoinBlockHash) {
      return { status: 'error', message: 'local tip stateDigest and bitcoinBlockHash required' };
    }

    const tipCheck = Contract.validateWithdrawalRequest(request, tip);
    if (!tipCheck.ok) {
      return { status: 'error', message: tipCheck.error || 'withdrawal request invalid vs tip' };
    }

    if (threshold >= 2) {
      const witnesses = Array.isArray(body.withdrawalWitnesses)
        ? body.withdrawalWitnesses
        : (Array.isArray(body.witnesses) ? body.witnesses : []);
      const meet = Contract.meetWithdrawalWitnessThreshold(
        request,
        witnesses,
        validators,
        threshold
      );
      if (!meet.ok) {
        return { status: 'error', message: meet.error || 'insufficient withdrawal witnesses' };
      }
    }

    const burnGate = this._federationPegOutBurnGate(request, body);
    if (burnGate.status === 'error') return burnGate;

    const signGate = this._federationValidatorSignGate(null);
    if (!signGate.ok) {
      return { status: 'error', message: signGate.error || 'validator sign gate failed' };
    }

    const vaultOpts = this._federationVaultBuildOpts(validators);
    let built;
    try {
      built = federationVault.buildFederationVaultFromPolicy({
        validators,
        threshold,
        networkName: bitcoin.network || 'mainnet',
        publisher: vaultOpts.publisher,
        csvBlocks: vaultOpts.csvBlocks,
        softMode: vaultOpts.softMode,
        internalKeyMode: vaultOpts.internalKeyMode
      });
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }
    const vaultAddress = String(request.vaultAddress || body.vaultAddress || built.address).trim();
    if (vaultAddress !== built.address) {
      return { status: 'error', message: 'vaultAddress does not match hub federation policy vault' };
    }
    const fundedTxHex = String(body.fundedTxHex || body.txHex || '').trim();
    if (!fundedTxHex) {
      return { status: 'error', message: 'fundedTxHex is required (full raw tx hex paying the vault)' };
    }
    try {
      const r = Contract.prepareWithdrawalFromRequest({
        request: Object.assign({}, request, { vaultAddress }),
        tip,
        fundedTxHex,
        genesis: {
          validators,
          threshold,
          network: bitcoin.network || 'mainnet',
          spendPolicy: built.policy
        },
        spend: {
          address: built.address,
          network: bitcoin.network || 'mainnet',
          policy: built.policy
        },
        leafId: body.leafId || body.tierId || request.tierId || undefined,
        ctx: body.ctx && typeof body.ctx === 'object' ? body.ctx : undefined
      });
      if (Number(r.destSats) !== Number(request.amountSats)) {
        return {
          status: 'error',
          message: `PSBT destSats ${r.destSats} does not match request amountSats ${request.amountSats}`
        };
      }
      // A dry run burns nothing, so it must not hand out a spend.
      // A preview burn still returns the PSBT: the withdrawal request commits to
      // this tip, and sealing the burn moves that digest. Broadcast refuses the
      // signed transaction until the burn is in the sealed reserve.
      if (burnGate.skipped) {
        return {
          type: 'PrepareFederationVaultWithdrawalPsbtResult',
          dryRun: true,
          leaves: built.leaves || [],
          tip,
          conservation: burnGate.reserve || null,
          destSats: r.destSats
        };
      }
      if (burnGate.patches && r.psbtBase64) {
        this._watchFederationVaultSpend(r.psbtBase64, request.requestId);
      }
      return {
        type: 'PrepareFederationVaultWithdrawalPsbtResult',
        leaves: built.leaves || [],
        tip,
        conservation: burnGate.reserve || null,
        burnPatches: burnGate.patches || null,
        ...r
      };
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }
  }

  /**
   * Remember vault inputs from a peg-out PSBT so broadcast can require the burn.
   * @param {string} psbtBase64
   * @param {string} requestId
   * @private
   */
  _watchFederationVaultSpend (psbtBase64, requestId) {
    const id = String(requestId || '').trim().toLowerCase();
    if (!id || !psbtBase64) return;
    let inputs = [];
    try {
      const bitcoin = require('bitcoinjs-lib');
      const psbt = bitcoin.Psbt.fromBase64(String(psbtBase64));
      inputs = (psbt.txInputs || []).map((input) => {
        const txid = Buffer.from(input.hash).reverse().toString('hex');
        return `${txid}:${input.index}`;
      });
    } catch (_) {
      return;
    }
    if (!inputs.length) return;
    const path = 'federation/vault-spend-watch.json';
    let map = {};
    try {
      if (this.fs && typeof this.fs.readFile === 'function') {
        const raw = this.fs.readFile(path);
        if (raw) map = JSON.parse(String(raw));
      }
    } catch (_) {
      map = {};
    }
    if (!map || typeof map !== 'object') map = {};
    for (const key of inputs) map[key] = id;
    try {
      if (this.fs && typeof this.fs.publish === 'function') this.fs.publish(path, map);
    } catch (_) {}
  }

  /**
   * A transaction that spends a watched vault input needs that peg-out's burn
   * in the sealed reserve. Other transactions are left alone.
   * @param {string} hex raw transaction
   * @returns {{ ok: true }|{ ok: false, error: string }}
   * @private
   */
  _federationVaultSpendSealed (hex) {
    let inputs = [];
    try {
      const bitcoin = require('bitcoinjs-lib');
      const tx = bitcoin.Transaction.fromHex(String(hex || '').replace(/\s+/g, ''));
      inputs = tx.ins.map((input) => {
        const txid = Buffer.from(input.hash).reverse().toString('hex');
        return `${txid}:${input.index}`;
      });
    } catch (_) {
      return { ok: true };
    }
    let map = {};
    try {
      if (this.fs && typeof this.fs.readFile === 'function') {
        const raw = this.fs.readFile('federation/vault-spend-watch.json');
        if (raw) map = JSON.parse(String(raw));
      }
    } catch (_) {
      map = {};
    }
    const watched = inputs.map((key) => map && map[key]).filter(Boolean);
    if (!watched.length) return { ok: true };
    if (!this._sidechainState) {
      try { this._sidechainState = sidechainState.loadState(this.fs); } catch (_) {}
    }
    const reserve = Federation.readReserve((this._sidechainState && this._sidechainState.content) || {});
    const sealed = new Set(
      (reserve.withdrawals || []).map((w) => String(w.requestId || '').toLowerCase()).filter(Boolean)
    );
    if (watched.every((id) => sealed.has(String(id).toLowerCase()))) return { ok: true };
    return { ok: false, error: 'peg-out burn is not sealed; refusing to broadcast the vault spend' };
  }

  /**
   * Local tip for federation vault / peg-out (Beacon + sidechain digests).
   * Binding fields (`stateDigest`, `bitcoinBlockHash`) always come from local state;
   * `override` may only supply non-binding fields such as `clock`.
   * @param {object} [override]
   * @returns {object}
   * @private
   */
  _federationVaultTipSnapshot (override = null) {
    const sidechain = this._getSidechainSnapshotForBeacon();
    const contracts = this._getContractsSnapshotForBeacon();
    const beacon = this._beaconEpochState || {};
    const tip = {
      stateDigest: sidechain.stateDigest || null,
      clock: sidechain.clock || 0,
      bitcoinBlockHash: beacon.lastBlockHash || null,
      bitcoinHeight: beacon.height != null ? Number(beacon.height) : null,
      contracts
    };
    if (override && typeof override === 'object') {
      if (override.clock != null) tip.clock = Number(override.clock);
      if (override.bitcoinHeight != null && tip.bitcoinHeight == null) {
        tip.bitcoinHeight = Number(override.bitcoinHeight);
      }
    }
    return tip;
  }

  /**
   * Peg-out rate limits (Liquid SideSwap lesson). The daily total is read from
   * the sealed reserve ledger, so it holds across restarts and previews.
   * @param {number} amountSats
   * @param {string} [requestId] Already-burned requests are not counted twice
   * @returns {{ ok: true }|{ ok: false, error: string }}
   * @private
   */
  _federationPegOutLimitsOk (amountSats, requestId = '') {
    const amount = Math.round(Number(amountSats));
    const bitcoin = this._getBitcoinService();
    const network = (bitcoin && bitcoin.network) || 'regtest';
    const isMain = /^(main|mainnet|livenet|bitcoin)$/i.test(String(network));
    const pick = (envName, settingKey, fallback) => {
      const raw = process.env[envName];
      if (raw != null && String(raw).trim() !== '' && Number.isFinite(Number(raw))) {
        return Number(raw);
      }
      const cfg = this.settings && this.settings.distributed && this.settings.distributed[settingKey];
      if (cfg != null && Number.isFinite(Number(cfg))) return Number(cfg);
      return fallback;
    };
    // 1 BTC mainnet default; effectively open on regtest
    const maxOne = pick('FABRIC_FEDERATION_PEGOUT_MAX_SATS', 'pegOutMaxSats', isMain ? 100000000 : 2100000000000000);
    const maxDaily = pick('FABRIC_FEDERATION_PEGOUT_DAILY_MAX_SATS', 'pegOutDailyMaxSats', isMain ? 500000000 : 2100000000000000);
    if (amount > maxOne) {
      return { ok: false, error: `amountSats exceeds peg-out max (${maxOne})` };
    }
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    const day = new Date().toISOString().slice(0, 10);
    const id = String(requestId || '').toLowerCase();
    const sealed = Federation.readReserve((this._sidechainState && this._sidechainState.content) || {}).withdrawals
      .filter((w) => String(w.burnedAt || '').slice(0, 10) === day && String(w.requestId || '').toLowerCase() !== id)
      .reduce((sum, w) => sum + (Number(w.amountSats) || 0), 0);
    if (sealed + amount > maxDaily) {
      return { ok: false, error: `amountSats exceeds daily peg-out max (${maxDaily})` };
    }
    return { ok: true };
  }

  /**
   * Ensure reserve burn + conservation before vault PSBT.
   * Preview-only for new burns — caller seals via SubmitSidechainStatePatch.
   * @param {object} request
   * @param {object} body
   * @returns {Object} `{ status: 'success', reserve, patches? }` or `{ status: 'error', message }`
   * @private
   */
  _federationPegOutBurnGate (request, body = {}) {
    const limits = this._federationPegOutLimitsOk(request.amountSats, request.requestId);
    if (!limits.ok) return { status: 'error', message: limits.error };

    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    const content = (this._sidechainState && this._sidechainState.content) || {};
    const skipBurn = body.skipReserveBurn === true || body.dryRun === true;
    if (skipBurn) {
      const reserve = Federation.readReserve(content);
      const cons = Federation.assertConservation(reserve);
      if (!cons.ok) return { status: 'error', message: cons.error };
      return { status: 'success', reserve, skipped: true };
    }

    // Prefer already-burned ledger row matching requestId.
    const reserve = Federation.readReserve(content);
    const existing = reserve.withdrawals.find(
      (w) => String(w.requestId || '').toLowerCase() === String(request.requestId).toLowerCase()
    );
    if (existing) {
      if (Number(existing.amountSats) !== Number(request.amountSats)) {
        return { status: 'error', message: 'burned amount does not match withdrawal request' };
      }
      const cons = Federation.assertConservation(reserve);
      if (!cons.ok) return { status: 'error', message: cons.error };
      return { status: 'success', reserve };
    }

    if (body.requirePriorBurn === true) {
      return { status: 'error', message: 'peg-out burn required before PrepareFederationVaultWithdrawalPsbt' };
    }

    const burned = Federation.applyPegOutBurn(content, {
      requestId: request.requestId,
      amountSats: request.amountSats,
      destinationAddress: request.destinationAddress
    }, {
      vaultConfirmedSats: body.vaultConfirmedSats
    });
    if (!burned.ok) return { status: 'error', message: burned.error };

    // Preview only — do not mutate `_sidechainState.content` (seal via patches).
    return {
      status: 'success',
      reserve: burned.reserve,
      patches: Federation.patchesForReserve(burned.reserve)
    };
  }

  /**
   * Propose matured L1 deposit credit into federationReserve (seal via SubmitSidechainStatePatch).
   * @param {object} body
   * @returns {object}
   * @private
   */
  _rpcCreateFederationPegInCredit (body = {}) {
    const token = String(body.adminToken || body.token || '').trim();
    if (!this.setup.verifyAdminToken(token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const validators = this._distributedFederationValidatorsFromEnv();
    if (!validators.length) {
      return { status: 'error', message: 'No federation validators configured' };
    }
    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    if (body.vaultConfirmedSats == null) {
      return {
        status: 'error',
        message: 'vaultConfirmedSats required (verified L1 vault total)'
      };
    }
    const maturity = federationVault.DEFAULT_L1_DEPOSIT_MATURITY_BLOCKS;
    const credited = Federation.applyPegInCredit(
      this._sidechainState.content || {},
      {
        txid: body.txid,
        vout: body.vout,
        amountSats: body.amountSats,
        confirmations: body.confirmations
      },
      {
        depositMaturityBlocks: body.depositMaturityBlocks != null
          ? Number(body.depositMaturityBlocks)
          : maturity,
        vaultConfirmedSats: body.vaultConfirmedSats
      }
    );
    if (!credited.ok) return { status: 'error', message: credited.error };
    const patches = Federation.patchesForReserve(credited.reserve);
    return {
      status: 'success',
      type: 'CreateFederationPegInCreditResult',
      reserve: credited.reserve,
      patches,
      stateDigest: sidechainState.stateDigest(this._sidechainState),
      note: 'Apply patches via SubmitSidechainStatePatch (federation witness) to seal the credit'
    };
  }

  /**
   * Build tip-bound peg-out request + proposed burn patch (does not sign PSBT).
   * @param {object} body
   * @returns {object}
   * @private
   */
  _rpcProposeFederationPegOut (body = {}) {
    const token = String(body.adminToken || body.token || '').trim();
    if (!this.setup.verifyAdminToken(token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const validators = this._distributedFederationValidatorsFromEnv();
    if (!validators.length) {
      return { status: 'error', message: 'No federation validators configured' };
    }
    const limits = this._federationPegOutLimitsOk(body.amountSats);
    if (!limits.ok) return { status: 'error', message: limits.error };

    const tip = this._federationVaultTipSnapshot(body.tip);
    if (!tip.stateDigest || !tip.bitcoinBlockHash) {
      return { status: 'error', message: 'local tip stateDigest and bitcoinBlockHash required' };
    }
    const vaultOpts = this._federationVaultBuildOpts(validators);
    const threshold = this._distributedFederationThresholdEffective();
    const bitcoin = this._getBitcoinService();
    let built;
    try {
      built = federationVault.buildFederationVaultFromPolicy({
        validators,
        threshold,
        networkName: (bitcoin && bitcoin.network) || 'regtest',
        publisher: vaultOpts.publisher,
        csvBlocks: vaultOpts.csvBlocks,
        softMode: vaultOpts.softMode,
        internalKeyMode: vaultOpts.internalKeyMode
      });
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }

    let request;
    try {
      request = Contract.buildWithdrawalRequest({
        tip: Object.assign({ contractId: body.contractId || tip.stateDigest }, tip),
        contractId: body.contractId || tip.stateDigest,
        destinationAddress: body.destinationAddress || body.toAddress,
        amountSats: body.amountSats,
        feeSats: body.feeSats,
        vaultAddress: built.address,
        tierId: body.tierId || body.leafId,
        action: 'spend'
      });
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }

    if (!this._sidechainState) {
      this._sidechainState = sidechainState.loadState(this.fs);
    }
    const preview = Federation.applyPegOutBurn(
      this._sidechainState.content || {},
      {
        requestId: request.requestId,
        amountSats: request.amountSats,
        destinationAddress: request.destinationAddress
      },
      { vaultConfirmedSats: body.vaultConfirmedSats }
    );
    if (!preview.ok) return { status: 'error', message: preview.error };

    return {
      status: 'success',
      type: 'ProposeFederationPegOutResult',
      withdrawalRequest: request,
      burnPatches: Federation.patchesForReserve(preview.reserve),
      reservePreview: preview.reserve,
      vaultAddress: built.address,
      tip,
      threshold,
      note: 'Apply burnPatches via SubmitSidechainStatePatch (federation witness), collect ContractWithdrawalWitness, then PrepareFederationVaultWithdrawalPsbt'
    };
  }

  /**
   * Verify that a transaction pays at least amountSats to the given address.
   * @param {Object} bitcoin - Bitcoin service instance
   * @param {string} txid - Transaction ID
   * @param {string} address - Expected recipient address
   * @param {number} amountSats - Minimum amount in satoshis
   * @returns {Promise<boolean>}
   */
  _voutPayeeAddresses (vout) {
    const spk = vout && vout.scriptPubKey;
    if (!spk || typeof spk !== 'object') return [];
    const out = [];
    if (typeof spk.address === 'string' && spk.address) out.push(spk.address);
    if (Array.isArray(spk.addresses)) {
      for (const a of spk.addresses) {
        if (typeof a === 'string' && a) out.push(a);
      }
    }
    return out;
  }

  /**
   * Load a decoded tx for L1 payment checks.
   * Confirmed wallet sends leave the mempool; without a ready txindex,
   * `getrawtransaction` fails and Core tells you to use `gettransaction`.
   * @param {Object} bitcoin Bitcoin service
   * @param {string} txid
   * @returns {Promise<Object|null>} decoded tx with `vout` and `confirmations`
   */
  async _loadL1TxForVerification (bitcoin, txid, opts = {}) {
    const id = String(txid || '').trim();
    if (!bitcoin || !id) return null;
    try {
      const tx = await bitcoin._makeRPCRequest('getrawtransaction', [id, true]);
      if (tx && Array.isArray(tx.vout)) return tx;
    } catch (_) {}
    const fromHeight = Number(opts.fromHeight);
    if (Number.isFinite(fromHeight) && fromHeight >= 0) {
      // Without txindex a mined tx that isn't ours is found only by naming its block.
      try {
        const tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
        const floor = Math.max(fromHeight, tip - L1_TX_BLOCK_SEARCH_MAX);
        for (let h = tip; h >= floor; h--) {
          const hash = await bitcoin._makeRPCRequest('getblockhash', [h]);
          const block = await bitcoin._makeRPCRequest('getblock', [hash, 1]);
          if (block && Array.isArray(block.tx) && block.tx.includes(id)) {
            const tx = await bitcoin._makeRPCRequest('getrawtransaction', [id, true, hash]);
            if (tx && Array.isArray(tx.vout)) return tx;
            break;
          }
        }
      } catch (_) {}
    }
    let walletTx = null;
    try {
      if (bitcoin.walletName && typeof bitcoin._makeWalletRequest === 'function') {
        walletTx = await bitcoin._makeWalletRequest('gettransaction', [id], bitcoin.walletName);
      } else if (typeof bitcoin._makeRPCRequest === 'function') {
        walletTx = await bitcoin._makeRPCRequest('gettransaction', [id]);
      }
    } catch (_) {
      walletTx = null;
    }
    const hex = walletTx && typeof walletTx.hex === 'string' ? walletTx.hex : '';
    if (!hex) return null;
    const decoded = await bitcoin._makeRPCRequest('decoderawtransaction', [hex]);
    if (!decoded || !Array.isArray(decoded.vout)) return null;
    decoded.confirmations = Number(walletTx.confirmations != null ? walletTx.confirmations : 0);
    return decoded;
  }

  /**
   * Inspect whether a tx pays `address` at least `amountSats`, and return confirmation depth.
   * @returns {{ verified: boolean, confirmations: number, inMempool: boolean, matchedSats: number }}
   */
  async _l1PaymentVerificationDetail (bitcoin, txid, address, amountSats, opts = {}) {
    const empty = { verified: false, confirmations: 0, inMempool: false, matchedSats: 0 };
    try {
      const tx = await this._loadL1TxForVerification(bitcoin, txid, opts);
      if (!tx || !Array.isArray(tx.vout)) return empty;
      const amountBTC = amountSats / 100000000;
      let received = 0;
      for (const vout of tx.vout) {
        const addrs = this._voutPayeeAddresses(vout);
        if (addrs.includes(address)) received += Number(vout.value || 0);
      }
      const verified = received >= amountBTC;
      const confirmations = Number(tx.confirmations != null ? tx.confirmations : 0);
      let inMempool = verified && confirmations === 0;
      if (inMempool) {
        try {
          const mempool = await bitcoin._makeRPCRequest('getrawmempool', []).catch(() => []);
          inMempool = Array.isArray(mempool) && mempool.includes(txid);
        } catch (_) {
          inMempool = verified && confirmations === 0;
        }
      }
      return {
        verified,
        confirmations,
        inMempool: !!inMempool,
        matchedSats: Math.min(Number.MAX_SAFE_INTEGER, Math.round(received * SATS_PER_BTC)),
        hex: typeof tx.hex === 'string' ? tx.hex : null
      };
    } catch (err) {
      console.error('[HUB] _l1PaymentVerificationDetail error:', err);
      return empty;
    }
  }

  async _verifyL1Payment (bitcoin, txid, address, amountSats, opts = {}) {
    const d = await this._l1PaymentVerificationDetail(bitcoin, txid, address, amountSats, opts);
    return d.verified;
  }

  /**
   * Confirmation depth + mempool membership for txids (one getrawmempool, parallel getrawtransaction).
   * Used for document list / status without per-row mempool RPC.
   * @returns {Object<string, { confirmations: number|null, inMempool: boolean }>}
   */
  async _l1TxChainStatusBatch (bitcoin, txids) {
    const out = {};
    const unique = [...new Set((txids || []).map((t) => String(t || '').trim()).filter(Boolean))];
    if (!bitcoin || unique.length === 0) return out;
    let mempoolSet = null;
    try {
      const mempool = await bitcoin._makeRPCRequest('getrawmempool', []).catch(() => null);
      mempoolSet = Array.isArray(mempool) ? new Set(mempool) : null;
    } catch (_) {
      mempoolSet = null;
    }
    await Promise.all(unique.map(async (txid) => {
      try {
        const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
        if (!tx) {
          out[txid] = { confirmations: null, inMempool: false };
          return;
        }
        const confirmations = Number(tx.confirmations != null ? tx.confirmations : 0);
        const inMempool = confirmations === 0 && !!(mempoolSet && mempoolSet.has(txid));
        out[txid] = { confirmations, inMempool };
      } catch (_) {
        out[txid] = { confirmations: null, inMempool: false };
      }
    }));
    return out;
  }

  /**
   * Persist a txid → Fabric contract-flow label (survives restarts). Merged into wallet transaction lists.
   * @param {string} txid
   * @param {string} type - machine id (see `functions/txContractLabels.js`)
   * @param {object} [meta]
   */
  _mergePersistedTxLabel (txid, type, meta = {}) {
    const t = String(txid || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(t) || !type) return;
    let map = {};
    try {
      if (this.fs && typeof this.fs.readFile === 'function') {
        const raw = this.fs.readFile('fabric/tx-labels.json');
        if (raw) map = JSON.parse(raw);
      }
    } catch (_) {
      map = {};
    }
    if (!map[t]) map[t] = { types: [], meta: {} };
    if (!map[t].types.includes(type)) map[t].types.push(type);
    if (meta && typeof meta === 'object') Object.assign(map[t].meta, meta);
    try {
      if (this.fs && typeof this.fs.publish === 'function') {
        this.fs.publish('fabric/tx-labels.json', map);
      }
    } catch (e) {
      console.warn('[HUB] fabric/tx-labels.json persist failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * Build lower-case txid → { types, meta } from disk + in-memory Hub state (contracts, HTLC, Payjoin).
   * @returns {Object<string, { types: string[], meta: object }>}
   */
  _collectFabricTxLabelMap () {
    const out = {};
    const add = (txid, type, meta = {}) => {
      const x = String(txid || '').trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(x) || !type) return;
      if (!out[x]) out[x] = { types: [], meta: {} };
      if (!out[x].types.includes(type)) out[x].types.push(type);
      if (meta && typeof meta === 'object') Object.assign(out[x].meta, meta);
    };

    try {
      if (this.fs && typeof this.fs.readFile === 'function') {
        const raw = this.fs.readFile('fabric/tx-labels.json');
        if (raw) {
          const parsed = JSON.parse(raw);
          for (const [k, v] of Object.entries(parsed)) {
            if (!v || typeof v !== 'object') continue;
            const kt = String(k).trim().toLowerCase();
            if (!/^[a-f0-9]{64}$/.test(kt)) continue;
            if (Array.isArray(v.types)) v.types.forEach((ty) => add(kt, ty, v.meta || {}));
          }
        }
      }
    } catch (_) {}

    try {
      const col = this._state && this._state.content && this._state.content.collections && this._state.content.collections.contracts;
      if (col && typeof col === 'object') {
        for (const c of Object.values(col)) {
          if (c && c.txid && c.type === 'StorageContract') {
            add(c.txid, 'storage_contract', { documentId: c.document, contractId: c.id });
          }
        }
      }
    } catch (_) {}

    try {
      for (const s of this._inventoryHtlcById.values()) {
        if (s && s.fundedTxid) {
          add(s.fundedTxid, 'inventory_htlc', {
            documentId: s.documentId,
            settlementId: s.settlementId,
            phase: 'fund',
            amountSats: Number.isFinite(Number(s.amountSats)) ? Math.round(Number(s.amountSats)) : undefined
          });
        }
        if (s && s.claimTxid) {
          add(s.claimTxid, 'inventory_htlc_claim', {
            documentId: s.documentId,
            settlementId: s.settlementId,
            phase: 'seller_claim',
            amountSats: Number.isFinite(Number(s.amountSats)) ? Math.round(Number(s.amountSats)) : undefined
          });
        }
      }
    } catch (_) {}

    try {
      const pj = this._getPayjoinService();
      if (pj && pj._payjoinState && pj._payjoinState.sessions) {
        for (const session of Object.values(pj._payjoinState.sessions)) {
          if (!session || !session.proposals) continue;
          for (const p of Object.values(session.proposals)) {
            if (!p) continue;
            const id = pj.extractProposalTxid(p);
            if (id) {
              add(id, 'payjoin', {
                sessionId: session.id,
                proposalId: p.id,
                amountSats: Number.isFinite(Number(session.amountSats)) ? Math.round(Number(session.amountSats)) : undefined
              });
            }
          }
        }
      }
    } catch (_) {}

    return out;
  }

  /**
   * Label txs that pay to a Payjoin session deposit address (BIP21 deposit flow).
   * @param {Array<object>} transactions
   * @returns {Array<object>}
   */
  _applyPayjoinDepositAddressLabels (transactions) {
    const pj = this._getPayjoinService();
    if (!pj || !pj._payjoinState || !Array.isArray(transactions)) return transactions;
    const sessions = Object.values(pj._payjoinState.sessions || {});
    if (sessions.length === 0) return transactions;
    const byAddr = new Map();
    for (const s of sessions) {
      const addr = s && s.address ? String(s.address).trim() : '';
      if (addr) byAddr.set(addr, { sessionId: s.id, label: s.label || '' });
    }
    if (byAddr.size === 0) return transactions;

    const mergeOnto = (tx, type, meta) => {
      const existing = tx.fabricContract;
      const types = [...new Set([...((existing && existing.types) || []), type])];
      const m = { ...((existing && existing.meta) || {}), ...meta };
      return {
        ...tx,
        fabricContract: {
          types,
          label: txContractLabels.summarizeContractTypes(types),
          meta: m
        }
      };
    };

    return transactions.map((tx) => {
      if (!tx || !Array.isArray(tx.vout)) return tx;
      let meta = null;
      for (const v of tx.vout) {
        const spk = v.scriptPubKey;
        if (!spk || typeof spk !== 'object') continue;
        const one = typeof spk.address === 'string' ? spk.address : null;
        const many = Array.isArray(spk.addresses) ? spk.addresses : [];
        const addrs = one ? [one] : many;
        for (const a of addrs) {
          if (a && byAddr.has(a)) {
            meta = Object.assign({ payjoinAddress: a }, byAddr.get(a));
            break;
          }
        }
        if (meta) break;
      }
      if (!meta) return tx;
      return mergeOnto(tx, 'payjoin_deposit', meta);
    });
  }

  _decorateTransactionsWithFabricLabels (transactions) {
    if (!Array.isArray(transactions)) return [];
    const map = this._collectFabricTxLabelMap();
    const merged = txContractLabels.mergeLabelsOntoTransactions(transactions, map);
    return this._applyPayjoinDepositAddressLabels(merged);
  }

  _computeNodeWealthSummaryFromLabels () {
    const map = this._collectFabricTxLabelMap();
    const totals = {
      payjoin: 0,
      payjoinDeposit: 0,
      inventoryHtlcFund: 0,
      inventoryHtlcClaim: 0,
      storageContract: 0,
      totalLabeled: 0
    };
    const counts = {
      payjoin: 0,
      payjoinDeposit: 0,
      inventoryHtlcFund: 0,
      inventoryHtlcClaim: 0,
      storageContract: 0,
      totalLabeled: 0
    };
    const amountFor = (row) => {
      if (!row || !row.meta) return 0;
      const a = Number(
        row.meta.amountSats != null
          ? row.meta.amountSats
          : (row.meta.purchasePriceSats != null ? row.meta.purchasePriceSats : 0)
      );
      return Number.isFinite(a) && a > 0 ? Math.round(a) : 0;
    };
    for (const row of Object.values(map || {})) {
      if (!row || !Array.isArray(row.types)) continue;
      const amount = amountFor(row);
      const hasType = (t) => row.types.includes(t);
      if (hasType('payjoin')) {
        counts.payjoin += 1;
        if (amount > 0) totals.payjoin += amount;
      }
      if (hasType('payjoin_deposit')) {
        counts.payjoinDeposit += 1;
        if (amount > 0) totals.payjoinDeposit += amount;
      }
      if (hasType('inventory_htlc')) {
        counts.inventoryHtlcFund += 1;
        if (amount > 0) totals.inventoryHtlcFund += amount;
      }
      if (hasType('inventory_htlc_claim')) {
        counts.inventoryHtlcClaim += 1;
        if (amount > 0) totals.inventoryHtlcClaim += amount;
      }
      if (hasType('storage_contract')) {
        counts.storageContract += 1;
        if (amount > 0) totals.storageContract += amount;
      }
      if (row.types.length > 0) counts.totalLabeled += 1;
    }
    totals.totalLabeled = totals.payjoin + totals.storageContract;
    return { counts, totals };
  }

  /**
   * Seller settlements survive restarts: a funded HTLC the seller has not claimed
   * yet is money it loses to the buyer's refund path once forgotten.
   * @private
   */
  _loadInventoryHtlcSettlements () {
    if (this._inventoryHtlcLoaded) return;
    this._inventoryHtlcLoaded = true;
    try {
      if (!this.fs || typeof this.fs.readFile !== 'function') return;
      const raw = this.fs.readFile('bitcoin/inventory-htlc.json');
      if (!raw) return;
      const j = JSON.parse(raw);
      const saved = j && j.settlements && typeof j.settlements === 'object' ? j.settlements : {};
      for (const [k, v] of Object.entries(saved)) {
        if (v && typeof v === 'object' && !this._inventoryHtlcById.has(k)) this._inventoryHtlcById.set(k, v);
      }
    } catch (_) {
      /* missing or invalid file */
    }
  }

  /**
   * Direct-purchase invoices by invoice id, loaded once from `bitcoin/purchase-invoices.json`.
   * @private
   * @returns {Object<string, object>}
   */
  _loadPurchaseInvoices () {
    if (!this._purchaseInvoicesLoaded) {
      this._purchaseInvoicesLoaded = true;
      try {
        const raw = this.fs && typeof this.fs.readFile === 'function'
          ? this.fs.readFile('bitcoin/purchase-invoices.json')
          : null;
        const saved = raw ? JSON.parse(raw).invoices : null;
        for (const [k, v] of Object.entries(saved || {})) {
          if (v && typeof v === 'object' && !this._purchaseRequests[k]) this._purchaseRequests[k] = v;
        }
      } catch (_) {
        /* missing or invalid file */
      }
    }
    return this._purchaseRequests;
  }

  /** @private */
  _persistPurchaseInvoices () {
    const invoices = this._loadPurchaseInvoices();
    const now = Date.now();
    for (const [k, v] of Object.entries(invoices)) {
      if (!v || now - Date.parse(v.createdAt || 0) > PURCHASE_INVOICE_TTL_MS) delete invoices[k];
    }
    try {
      if (this.fs && typeof this.fs.publish === 'function') {
        this.fs.publish('bitcoin/purchase-invoices.json', { invoices, updatedAt: now });
      }
    } catch (e) {
      console.warn('[HUB] bitcoin/purchase-invoices.json persist failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * Room for one more direct-purchase invoice, or why there is none. Anyone may ask
   * for invoices, so a full book never drops one whose address received coins:
   * claimed invoices go first, then unpaid ones over an hour old.
   * @private
   * @returns {Promise<string|null>} refusal message, or null to go ahead
   */
  async _makeRoomForPurchaseInvoice (bitcoin) {
    const now = Date.now();
    this._purchaseInvoiceTimes = (this._purchaseInvoiceTimes || []).filter((t) => now - t < 60 * 1000);
    if (this._purchaseInvoiceTimes.length >= PURCHASE_INVOICE_PER_MINUTE) {
      return 'Too many purchase invoices this minute; try again shortly.';
    }
    this._purchaseInvoiceTimes.push(now);
    const invoices = this._loadPurchaseInvoices();
    const count = () => Object.keys(invoices).length;
    if (count() < PURCHASE_INVOICE_MAX) return null;
    const age = (k) => Date.parse(invoices[k].createdAt || 0) || 0;
    const oldest = (a, b) => age(a) - age(b);
    for (const k of Object.keys(invoices).filter((k) => invoices[k].claimedTxid).sort(oldest)) {
      if (count() < PURCHASE_INVOICE_MAX) return null;
      delete invoices[k];
    }
    const wallet = bitcoin && typeof bitcoin._makeWalletRequest === 'function'
      ? (method, params) => bitcoin._makeWalletRequest(method, params, bitcoin.walletName)
      : null;
    const stale = Object.keys(invoices)
      .filter((k) => now - age(k) > PURCHASE_INVOICE_UNPAID_MS)
      .sort(oldest)
      .slice(0, 100);
    for (const k of wallet ? stale : []) {
      if (count() < PURCHASE_INVOICE_MAX) break;
      try {
        const received = await wallet('getreceivedbyaddress', [invoices[k].address, 0]);
        if (Number(received) === 0) delete invoices[k];
      } catch (_) {
        break;
      }
    }
    return count() < PURCHASE_INVOICE_MAX ? null : 'Too many open purchase invoices; try again later.';
  }

  /**
   * The invoice for `documentId` that `claimToken` redeems (and `invoiceId`, when given, names).
   * @private
   */
  _findPurchaseInvoice (documentId, claimToken, invoiceId) {
    const token = typeof claimToken === 'string' ? claimToken.trim() : '';
    if (!/^[0-9a-f]{64}$/i.test(token)) return null;
    const hash = Buffer.from(crypto.createHash('sha256').update(token.toLowerCase()).digest('hex'));
    for (const v of Object.values(this._loadPurchaseInvoices())) {
      if (!v || v.documentId !== documentId || typeof v.claimTokenHash !== 'string') continue;
      if (invoiceId && v.invoiceId !== String(invoiceId)) continue;
      const stored = Buffer.from(v.claimTokenHash);
      if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash)) return v;
    }
    return null;
  }

  /** @private */
  _persistInventoryHtlcSettlements () {
    try {
      if (!this.fs || typeof this.fs.publish !== 'function') return;
      const settlements = Object.fromEntries(this._inventoryHtlcById);
      this.fs.publish('bitcoin/inventory-htlc.json', { settlements, updatedAt: Date.now() });
    } catch (e) {
      console.warn('[HUB] bitcoin/inventory-htlc.json persist failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * Funded and not yet claimed for good: no claim, or one the Hub still follows to a confirmation.
   * @private
   */
  _inventoryHtlcUnclaimed (v) {
    if (!v || !v.fundedTxid) return false;
    if (!v.claimTxid) return true;
    return !!(v.claimToWallet && v.claimTxHex && !v.claimConfirmed && !v.claimAbandoned);
  }

  _pruneInventoryHtlcSettlements () {
    this._loadInventoryHtlcSettlements();
    const now = Date.now();
    for (const [k, v] of this._inventoryHtlcById) {
      if (this._inventoryHtlcUnclaimed(v)) continue;
      if (!v || now - (v.createdAt || 0) > INVENTORY_HTLC_TTL_MS) this._inventoryHtlcById.delete(k);
    }
    // Evict unpaid quotes from whoever holds the most, so one peer asking over and
    // over only pushes out its own quotes, never a quiet buyer's. Sales already
    // claimed go only after every unpaid quote, oldest first.
    const open = new Map();
    const sold = [];
    for (const [key, v] of this._inventoryHtlcById) {
      if (this._inventoryHtlcUnclaimed(v)) continue;
      const entry = { key, t: (v && v.createdAt) || 0 };
      if (v && v.fundedTxid) {
        sold.push(entry);
        continue;
      }
      const who = this._inventoryHtlcRequesterKey(v);
      if (!open.has(who)) open.set(who, []);
      open.get(who).push(entry);
    }
    for (const list of open.values()) list.sort((a, b) => a.t - b.t);
    sold.sort((a, b) => a.t - b.t);
    const evict = (list) => this._inventoryHtlcById.delete(list.shift().key);
    for (const list of open.values()) {
      while (list.length > INVENTORY_HTLC_MAX_PER_REQUESTER) evict(list);
    }
    while (this._inventoryHtlcById.size > INVENTORY_HTLC_MAX_SETTLEMENTS) {
      let most = null;
      for (const list of open.values()) {
        if (list.length && (!most || list.length > most.length)) most = list;
      }
      if (most) evict(most);
      else if (sold.length) evict(sold);
      else break;
    }
  }

  /**
   * Who asked for a quote: the peer id its own session authenticated, else the
   * connection it came through (a relayed request's claimed id proves nothing).
   * @private
   */
  _inventoryHtlcRequesterKey (v) {
    if (v && v.requesterConnection && v.requesterFabricId) return `id:${v.requesterFabricId}`;
    if (v && v.relayReturnHop) return `via:${v.relayReturnHop}`;
    return `conn:${(v && v.requesterConnection) || '?'}`;
  }

  _sellerHtlcPubkeyCompressed () {
    const k = this.agent && this.agent.key;
    if (!k || !k.public || typeof k.public.encodeCompressed !== 'function') return null;
    try {
      return Buffer.from(k.public.encodeCompressed('hex'), 'hex');
    } catch (e) {
      return null;
    }
  }

  /**
   * Send document bytes to a connected peer (P2P_FILE_SEND chunks).
   * @param {string} address - Peer connection key (host:port) — immediate next hop.
   * @param {string|Object} docOrId - Document id or in-memory `{ id, contentBase64, ... }`.
   * @param {Object|null} [fileRelayMeta] - When set, each chunk includes `deliveryFabricId` / `fileRelayTtl` so intermediaries can forward (HTLC phase 2 over a relay).
   * @returns {Promise<{status: string, document: (Object|undefined), message: (string|undefined)}>}
   */
  /**
   * Seal a document for priced publish: ciphertext-at-rest + hub-only content key K.
   * @param {string} documentId
   * @param {object} parsed - documents/{id}.json body
   * @returns {Promise<{ parsed: object, key: Buffer }>}
   */
  async _sealDocumentForPricedPublish (documentId, parsed) {
    if (documentContentKey.isSealedDocument(parsed)) {
      const key = documentContentKey.readContentKey(this.fs, documentId);
      if (!key) throw new Error('sealed document missing content key on hub');
      return { parsed, key };
    }
    if (!parsed || !parsed.contentBase64) throw new Error('document content not available to seal');
    const plain = Buffer.from(String(parsed.contentBase64), 'base64');
    const sizeErr = this._validateDocumentSize(plain);
    if (sizeErr) throw new Error(sizeErr.message || 'document too large to seal');
    const Document = require('@fabric/core/types/document');
    const { createBlobBatch, CONVERGENT_SCHEME } = require('@fabric/core/functions/documentSealedExchange');
    const doc = Document.seal(plain, { documentId });
    const blobs = [];
    let ciphertext = Buffer.alloc(0);
    for (const leaf of doc.blobs) {
      const bytes = doc.bytesFor(leaf.index);
      ciphertext = Buffer.concat([ciphertext, bytes]);
      blobs.push({
        index: leaf.index,
        blobHashHex: leaf.blobHashHex,
        keyHashHex: leaf.paymentHashHex,
        iv: leaf.iv,
        ciphertextBase64: bytes.toString('base64')
      });
    }
    const { batch, secretHex } = createBlobBatch({
      documentId,
      merkleRootHex: doc.merkleRootHex,
      blobs: doc.blobs.map((leaf) => ({
        blobIndex: leaf.index,
        blobHashHex: leaf.blobHashHex,
        keyHex: doc.keyFor(leaf.index)
      }))
    });
    const secret = Buffer.from(secretHex, 'hex');
    await documentContentKey.writeContentKey(this.fs, documentId, secret);
    await this.fs.publish(`documents/${documentId}.batches`, {
      type: 'DocumentBlobBatch',
      documentId: String(documentId),
      batches: [batch]
    });
    const next = {
      ...parsed,
      contentBase64: ciphertext.toString('base64'),
      size: plain.length,
      encryption: {
        scheme: CONVERGENT_SCHEME,
        perBlob: true,
        merkleRootHex: doc.merkleRootHex,
        blobTotal: doc.blobs.length
      },
      parts: blobs.map((b) => ({
        index: b.index,
        blobHashHex: b.blobHashHex,
        keyHashHex: b.keyHashHex,
        iv: b.iv,
        size: Buffer.from(b.ciphertextBase64, 'base64').length
      })),
      sealedAt: new Date().toISOString()
    };
    await this.fs.publish(`documents/${documentId}.json`, next);
    if (this._state.documents && this._state.documents[documentId]) {
      this._state.documents[documentId] = {
        ...this._state.documents[documentId],
        size: next.size,
        encryption: next.encryption,
        sealedAt: next.sealedAt
      };
    }
    return { parsed: next, key: secret };
  }

  /**
   * A document file, parsed, or null.
   * @param {string} documentId
   * @returns {Object|null}
   * @private
   */
  _readDocumentFile (documentId) {
    const id = this._normalizeDocumentId(documentId);
    if (!id || !this.fs) return null;
    try {
      const raw = this.fs.readFile(`documents/${id}.json`);
      return raw ? parseFilesystemJson(raw) : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Versions before an editable contract existed, oldest first, following
   * each file's `parent` back from `documentId`.
   * @param {string} documentId
   * @returns {Object[]}
   * @private
   */
  _legacyDocumentHistory (documentId) {
    const out = [];
    const seen = new Set();
    let id = this._normalizeDocumentId(documentId);
    while (id && !seen.has(id) && out.length < 1000) {
      seen.add(id);
      const doc = this._readDocumentFile(id);
      if (!doc) break;
      const sealed = documentContentKey.isSealedDocument(doc);
      out.unshift({
        id,
        sha256: doc.sha256 || id,
        name: doc.name,
        mime: doc.mime,
        size: doc.size,
        edited: doc.edited || doc.created,
        merkleRootHex: sealed && doc.encryption ? doc.encryption.merkleRootHex : undefined
      });
      id = this._normalizeDocumentId(doc.parent);
    }
    return out;
  }

  /**
   * Write `contractId`, `revision`, and `parent` onto a held version (file,
   * in-memory row, and catalog row).
   * @param {string} documentId
   * @param {{ contractId: string, revision: number, parent: (string|null) }} fields
   * @returns {Promise<boolean>} Whether anything changed.
   * @private
   */
  async _applyDocumentContractFields (documentId, fields) {
    const id = this._normalizeDocumentId(documentId);
    const doc = this._readDocumentFile(id);
    if (!doc) return false;
    // A copy whose digests disagree with the signed revision is not that version.
    if (fields.sha256 && doc.sha256 && String(doc.sha256).toLowerCase() !== fields.sha256) return false;
    const heldRoot = doc.merkleRootHex || (doc.encryption && doc.encryption.merkleRootHex) || null;
    if (fields.merkleRootHex && heldRoot && String(heldRoot).toLowerCase() !== fields.merkleRootHex) return false;
    const parent = fields.parent || null;
    let changed = false;
    if (doc.contractId !== fields.contractId || doc.revision !== fields.revision || (doc.parent || null) !== parent) {
      await this.fs.publish(`documents/${id}.json`, {
        ...doc,
        contractId: fields.contractId,
        revision: fields.revision,
        parent
      });
      changed = true;
    }
    const patch = (row) => {
      if (!row) return;
      row.contractId = fields.contractId;
      row.revision = fields.revision;
      row.parent = parent;
    };
    patch(this._state.documents && this._state.documents[id]);
    const catalog = this._state.content && this._state.content.collections && this._state.content.collections.documents;
    if (catalog && catalog[id] && (catalog[id].contractId !== fields.contractId || catalog[id].revision !== fields.revision)) {
      patch(catalog[id]);
      changed = true;
    }
    return changed;
  }

  /**
   * Bring held versions of a document contract in line with its history.
   * @param {string} contractId
   * @returns {Promise<void>}
   * @private
   */
  async _onDocumentContractChanged (contractId) {
    if (!this.documentContracts || !contractId) return;
    const view = this.documentContracts.get(contractId);
    if (!view) return;
    let changed = false;
    for (const rev of view.revisions.concat(view.forks)) {
      const row = this.documentContracts.contractFor(rev.documentIdentifier);
      if (!row || row.contractId !== view.contractId || row.frameId !== rev.frameId) continue;
      if (await this._applyDocumentContractFields(rev.documentIdentifier, {
        contractId: view.contractId,
        revision: rev.revision,
        parent: rev.previousDocumentIdentifier,
        sha256: rev.sha256,
        merkleRootHex: rev.merkleRootHex
      })) changed = true;
    }
    if (changed) {
      this._refreshChainState('document-contract');
      this.commit();
    }
  }

  /**
   * A document contract with, per version, whether this Hub holds it and at
   * what price it is listed.
   * @param {string} contractId
   * @returns {Object|null}
   * @private
   */
  _documentContractJson (contractId) {
    if (!this.documentContracts) return null;
    const view = this.documentContracts.get(contractId);
    if (!view) return null;
    const catalog = (this._state.content && this._state.content.collections && this._state.content.collections.documents) || {};
    const offers = this._state.content && this._state.content.collections
      ? this._state.content.collections[documentInventoryMarket.COLLECTION] || {}
      : {};
    const annotate = (rev) => {
      const id = rev.documentIdentifier;
      const listed = catalog[id] || null;
      const remote = Object.values(offers).filter((row) => row && (row.documentId === id || row.id === id || row.sha256 === id));
      return {
        ...rev,
        held: !!this._readDocumentFile(id),
        published: !!(listed && listed.published),
        purchasePriceSats: listed && listed.purchasePriceSats ? listed.purchasePriceSats : null,
        offers: remote.length
      };
    };
    return {
      ...view,
      head: view.head ? annotate(view.head) : null,
      revisions: view.revisions.map(annotate),
      forks: view.forks.map(annotate)
    };
  }

  /**
   * Make a held document editable (see {@link DocumentContractsService#create}).
   * @param {Object} req `{ id, editors?, threshold?, note? }`
   * @returns {Promise<Object>}
   * @private
   */
  async _createDocumentContract (req = {}) {
    if (!this.documentContracts) throw new Error('document contracts are disabled on this Hub');
    const id = this._normalizeDocumentId(req.id || req.documentId);
    if (!id) throw new Error('id required');
    const existing = this.documentContracts.contractFor(id);
    if (existing) return { contract: this._documentContractJson(existing.contractId), created: false };
    const history = this._legacyDocumentHistory(id);
    if (!history.length) throw new Error('document not found');
    const contract = await this.documentContracts.create({
      history,
      editors: Array.isArray(req.editors) ? req.editors : [],
      threshold: req.threshold,
      note: req.note
    });
    await this._onDocumentContractChanged(contract.contractId);
    await this._appendFabricMessage('CreateDocumentContract', {
      contract: contract.contractId,
      document: id,
      name: contract.name,
      revisions: contract.revisions.length
    });
    return { contract: this._documentContractJson(contract.contractId), created: true };
  }

  /**
   * Versions of a document: its contract's history when it is editable, else
   * the in-memory lineage from before contracts.
   * @param {string} documentId
   * @returns {Object}
   * @private
   */
  _listDocumentRevisions (documentId) {
    const id = this._normalizeDocumentId(documentId);
    const row = id && this.documentContracts ? this.documentContracts.contractFor(id) : null;
    if (row) {
      const contract = this._documentContractJson(row.contractId);
      if (contract) {
        return {
          type: 'ListDocumentRevisionsResult',
          contractId: row.contractId,
          lineage: contract.revisions.length ? contract.revisions[0].documentIdentifier : id,
          documentId: id,
          revision: row.revision,
          head: contract.head,
          editable: contract.editable,
          revisions: contract.revisions,
          forks: contract.forks
        };
      }
    }
    const docs = this._state.documents || {};
    const seed = docs[id] || null;
    const lineage = (seed && (seed.lineage || seed.id)) || id;
    const revisions = Object.values(docs)
      .filter((doc) => doc && (doc.lineage || doc.id) === lineage)
      .sort((a, b) => Number(a.revision || 0) - Number(b.revision || 0));
    return {
      type: 'ListDocumentRevisionsResult',
      contractId: null,
      lineage,
      documentId: id,
      revisions,
      forks: []
    };
  }

  /**
   * @param {Object} req `{ contractId }` or `{ id }` (a version's document id).
   * @returns {Object}
   * @private
   */
  _getDocumentContractResult (req = {}) {
    if (!this.documentContracts) return { status: 'error', message: 'document contracts are disabled on this Hub' };
    let contractId = String(req.contractId || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(contractId)) {
      const id = this._normalizeDocumentId(req.id || req.documentId);
      const row = id ? this.documentContracts.contractFor(id) : null;
      contractId = row ? row.contractId : '';
    }
    const contract = contractId ? this._documentContractJson(contractId) : null;
    if (!contract) return { status: 'error', message: 'document contract not found' };
    const out = { type: 'GetDocumentContractResult', contract };
    if (req.includeFrames) {
      out.frames = this.documentContracts.frames(contractId).map((f) => ({
        id: f.id,
        parent: f.parent,
        author: f.author,
        fabric: `fabric:${f.hex}`
      }));
    }
    return out;
  }

  /**
   * @param {Object} req `{ fabric | frame | hex, adminToken? }`
   * @returns {Promise<Object>}
   * @private
   */
  async _submitDocumentRevisionFrame (req = {}) {
    if (!this.documentContracts) return { status: 'error', message: 'document contracts are disabled on this Hub' };
    const input = req.fabric || req.frame || req.hex;
    if (!input || typeof input !== 'string') return { status: 'error', message: 'fabric frame required' };
    const parsed = parseDocumentContractFrame(input);
    if (!parsed.ok) return { status: 'error', message: parsed.reason || 'not a document contract frame' };
    if (parsed.kind === 'publish' && !this._verifyOperatorAdminToken(req.adminToken || req.token)) {
      return { status: 'error', message: 'adminToken required to add a document contract' };
    }
    const result = await this.documentContracts.ingestFrame(input);
    if (!result.accepted && !result.duplicate && !result.pending) {
      return { status: 'error', message: result.reason || 'frame refused', contractId: result.contractId || null };
    }
    if (result.accepted && this.agent && typeof this.agent.relayFrom === 'function') {
      try {
        const buf = Buffer.from(parsed.hex, 'hex');
        this.agent.relayFrom('_hub', Message.fromBuffer(buf));
      } catch (_) { /* kept locally even when the mesh is down */ }
    }
    return Object.assign({ type: 'SubmitDocumentRevisionFrameResult', frameId: parsed.id }, result);
  }

  /**
   * Send a version's provenance to a peer ahead of its file, as point-to-point
   * `DocumentProvenance` envelopes (the frames split to fit a message). The
   * frames keep their editors' signatures; the envelope is signed by this peer.
   * @param {string} address
   * @param {string} documentId
   * @returns {number} Frames sent.
   * @private
   */
  _sendDocumentProvenanceToPeer (address, documentId) {
    if (!this.documentContracts) return 0;
    const provenance = this.documentContracts.provenanceFor(documentId);
    if (!provenance || !provenance.collection || !Array.isArray(provenance.collection.messages)) return 0;
    const frames = provenance.collection.messages.map((m) => m.hex).filter(Boolean);
    const budget = 48000;
    const parts = [];
    let current = [];
    let size = 0;
    for (const hex of frames) {
      if (current.length && size + hex.length > budget) {
        parts.push(current);
        current = [];
        size = 0;
      }
      current.push(hex);
      size += hex.length;
    }
    if (current.length) parts.push(current);
    parts.forEach((part, index) => {
      this._sendGenericFabricEnvelopeToPeer(address, {
        type: DOCUMENT_PROVENANCE_TYPE,
        object: {
          contractId: provenance.contractId,
          documentIdentifier: provenance.documentIdentifier,
          revision: provenance.revision,
          part: index + 1,
          parts: parts.length,
          frames: part
        }
      });
    });
    return frames.length;
  }

  /**
   * Keep the frames of a peer's `DocumentProvenance` envelope. Each frame is
   * checked on its own (editors' signatures, chain), so a partial or forged
   * envelope adds nothing that does not belong to the contract's history.
   * @param {Object} body Generic message body.
   * @param {Object} [origin]
   * @returns {Promise<number>} Frames kept.
   * @private
   */
  async _ingestDocumentProvenanceEnvelope (body, origin = null) {
    if (!this.documentContracts) return 0;
    const object = body && typeof body === 'object' ? (body.object || body) : {};
    const frames = Array.isArray(object.frames) ? object.frames.slice(0, 256) : [];
    let kept = 0;
    for (const hex of frames) {
      if (typeof hex !== 'string' || hex.length > 131072) continue;
      try {
        const res = await this.documentContracts.ingestFrame(hex);
        if (res.accepted) kept++;
      } catch (_) { /* skip a bad frame */ }
    }
    if (kept && this.settings && this.settings.debug) {
      console.log(`[HUB:DOCUMENTS] kept ${kept} provenance frame(s) from ${origin && origin.name ? origin.name : 'peer'}`);
    }
    return kept;
  }

  /**
   * Open a per-blob priced document with the batch preimage `S`.
   * Wraps live in the private batches file, not the public document.
   * @private
   * @param {Object} parsed
   * @param {Buffer} secret
   * @param {string} documentId
   * @returns {Buffer}
   */
  _openPerBlobDocument (parsed, secret, documentId) {
    const batch = this._readBlobBatch(documentId);
    if (!batch) throw new Error('sealed document missing batch wraps');
    const { openBlobBatch, openCiphertext } = require('@fabric/core/functions/documentSealedExchange');
    const body = Buffer.from(parsed.contentBase64, 'base64');
    const parts = [];
    let offset = 0;
    for (const part of parsed.parts || []) {
      const size = Number(part.size);
      if (!Number.isSafeInteger(size) || size <= 0 || offset + size > body.length) throw new Error(`blob ${part.index} is outside the delivered file`);
      const ciphertext = body.subarray(offset, offset + size);
      offset += size;
      // GCM only proves the seller's key; the blob must also be the one the batch commits.
      const blobHashHex = String(part.blobHashHex || '').toLowerCase();
      const leaf = batch.blobs.find((b) => Number(b.blobIndex) === Number(part.index));
      if (!/^[0-9a-f]{64}$/.test(blobHashHex) || !leaf || String(leaf.blobHashHex || '').toLowerCase() !== blobHashHex ||
        crypto.createHash('sha256').update(ciphertext).digest('hex') !== blobHashHex) {
        throw new Error(`blob ${part.index} does not match its committed hash`);
      }
      const opened = openBlobBatch({ batch, preimageHex: secret.toString('hex'), blobIndex: part.index });
      if (!opened.ok) throw new Error(opened.error || 'batch unwrap failed');
      parts.push(openCiphertext(ciphertext, Buffer.from(opened.keyHex, 'hex'), part.iv));
    }
    if (offset !== body.length) throw new Error('delivered file has bytes outside its blobs');
    return Buffer.concat(parts);
  }

  /**
   * The private batch of blob-key wraps for a per-blob sealed document, sealed
   * here or delivered with a bought copy. Absent from public document JSON.
   * @private
   * @param {string} documentId
   * @returns {Object|null} core `DocumentBlobBatch`
   */
  _readBlobBatch (documentId) {
    try {
      const raw = this.fs.readFile(`documents/${documentId}.batches`);
      if (!raw) return null;
      const stored = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
      const batch = stored && stored.batches && stored.batches[0];
      return batch && Array.isArray(batch.blobs) ? batch : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Header and per-blob entries for selling a per-blob sealed document: the
   * stored ciphertext goes as-is, each frame carrying its blob's IV and the
   * blob key wrapped under the batch preimage `S`.
   * @private
   * @param {Object} doc - documents/{id}.json body with `encryption.perBlob`
   * @param {Buffer} preimageBuf - `S`
   * @returns {{ header: Object, sealedParts: Array<Object> }|{ error: string }}
   */
  _perBlobShareMeta (doc, preimageBuf) {
    const batch = this._readBlobBatch(doc.id);
    if (!batch) return { error: 'sealed document missing batch wraps' };
    const paymentHashHex = documentContentKey.paymentHashHexFromKey(preimageBuf);
    if (String(batch.paymentHashHex).toLowerCase() !== paymentHashHex || String(batch.documentId) !== String(doc.id)) {
      return { error: 'HTLC preimage does not open this document\'s blob keys' };
    }
    const wraps = new Map(batch.blobs.map((b) => [Number(b.blobIndex), b]));
    const parts = Array.isArray(doc.parts) ? doc.parts : [];
    const sealedParts = parts.map((p, i) => {
      const w = Number(p.index) === i ? wraps.get(i) : null;
      return w ? { iv: p.iv, keyHashHex: p.keyHashHex, wrappedKeyHex: w.wrappedKeyHex, size: Number(p.size) } : null;
    });
    if (!sealedParts.length || sealedParts.some((p) => !p)) return { error: 'sealed document missing batch wraps' };
    return {
      header: {
        v: 2,
        scheme: doc.encryption.scheme,
        perBlob: true,
        merkleRootHex: String(batch.merkleRootHex || doc.encryption.merkleRootHex),
        blobTotal: sealedParts.length,
        paymentHashHex
      },
      sealedParts
    };
  }

  /**
   * Buyer-targeted HTLC key reveal (never embed preimage in relayed file chunks).
   * @param {string} address - next-hop connection key
   * @param {object} payload
   * @param {{ deliveryFabricId: (string|undefined), fileRelayTtl: (number|undefined)}|null} [relayMeta]
   */
  _sendHtlcKeyRevealToPeer (address, payload, relayMeta = null) {
    if (!address || !this.agent.connections[address]) {
      return { status: 'error', message: 'peer not connected' };
    }
    const body = {
      type: 'HTLC_KEY_REVEAL',
      settlementId: payload.settlementId,
      documentId: payload.documentId,
      preimageHex: payload.preimageHex,
      paymentHashHex: payload.paymentHashHex || null,
      created: Date.now()
    };
    if (relayMeta && relayMeta.deliveryFabricId) {
      let ttl = Number(relayMeta.fileRelayTtl);
      if (!Number.isFinite(ttl) || ttl <= 0) ttl = INVENTORY_FILE_RELAY_TTL;
      ttl = Math.min(16, Math.max(1, Math.round(ttl)));
      body.deliveryFabricId = String(relayMeta.deliveryFabricId).trim();
      body.fileRelayTtl = ttl;
    }
    // Mesh body = UTF-8 text (HTLC reveal JSON as opaque text, not a chat envelope).
    this._sendVectorToPeer(address, ['P2P_CHAT_MESSAGE', JSON.stringify(body)]);
    return { status: 'success' };
  }

  /**
   * Keep the content key a seller revealed to this Hub for a document it bought.
   * The key is kept only when SHA-256(key) is the payment hash on the delivered
   * file (`htlcFileV1`), so no peer can attach a key to another document. A
   * reveal that arrives before the file waits (a few, briefly) for it.
   * @param {object} reveal `HTLC_KEY_REVEAL` body
   * @returns {Promise<boolean>} true when the key is stored
   */
  async _acceptHtlcKeyReveal (reveal) {
    const documentId = this._normalizeDocumentId(reveal && reveal.documentId);
    const keyHex = String((reveal && reveal.preimageHex) || '').trim().toLowerCase();
    if (!documentId || /[\\/]/.test(documentId) || !/^[0-9a-f]{64}$/.test(keyHex)) return false;
    let doc = null;
    try {
      const raw = this.fs.readFile(`documents/${documentId}.json`);
      doc = raw ? JSON.parse(raw) : null;
    } catch (_) {}
    if (!this._pendingHtlcReveals) this._pendingHtlcReveals = new Map();
    if (!doc || !doc.htlcFileV1) {
      this._pendingHtlcReveals.delete(documentId);
      this._pendingHtlcReveals.set(documentId, { reveal: { documentId, preimageHex: keyHex }, at: Date.now() });
      while (this._pendingHtlcReveals.size > 32) {
        this._pendingHtlcReveals.delete(this._pendingHtlcReveals.keys().next().value);
      }
      return false;
    }
    this._pendingHtlcReveals.delete(documentId);
    const want = String(doc.htlcFileV1.paymentHashHex || '').toLowerCase();
    if (documentContentKey.paymentHashHexFromKey(keyHex) !== want) return false;
    await documentContentKey.writeContentKey(this.fs, documentId, Buffer.from(keyHex, 'hex'));
    if (documentFileShare.isPerBlobHeader(doc.htlcFileV1)) {
      // Same shape the seller keeps (`parts` here, wraps in the private batch file), so a resale sends it as-is.
      if (!documentContentKey.isSealedDocument(doc) && Array.isArray(doc.parts) && this._readBlobBatch(documentId)) {
        const header = doc.htlcFileV1;
        await this.fs.publish(`documents/${documentId}.json`, {
          ...doc,
          encryption: {
            scheme: documentContentKey.SEALED_SCHEMES.includes(header.scheme) ? header.scheme : documentContentKey.CONVERGENT_SCHEME,
            perBlob: true,
            merkleRootHex: String(header.merkleRootHex).toLowerCase(),
            blobTotal: Number(header.blobTotal)
          }
        });
      }
    } else if (!documentContentKey.isSealedDocument(doc)) {
      // Same ciphertext and IV as the seller's: a resale sends it as-is instead of sealing it again.
      await this.fs.publish(`documents/${documentId}.json`, {
        ...doc,
        encryption: {
          scheme: documentContentKey.SCHEME,
          iv: doc.htlcFileV1.iv,
          contentSha256: crypto.createHash('sha256').update(Buffer.from(doc.contentBase64, 'base64')).digest('hex')
        }
      });
    }
    this._loadInventoryPurchases();
    let delivered = false;
    for (const p of this._inventoryPurchases.values()) {
      if (p.documentId === documentId && p.paymentHashHex === want && p.status === 'PAID') {
        p.status = 'DELIVERED';
        p.deliveredAt = Date.now();
        delivered = true;
      }
    }
    if (delivered) this._persistInventoryPurchases();
    return true;
  }

  /**
   * Whether to store a file a peer pushed. A file this Hub paid for always gets in;
   * anything else counts against an hourly byte budget per sending host and in
   * total, so peers can't fill the disk with files nobody asked for.
   * @private
   * @param {string} documentId
   * @param {number} bytes
   * @param {string} [originName] - connection key (host:port)
   * @returns {boolean}
   */
  _admitIncomingFile (documentId, bytes, originName) {
    this._loadInventoryPurchases();
    for (const p of this._inventoryPurchases.values()) {
      if (p && p.documentId === documentId && p.status === 'PAID') return true;
    }
    const now = Date.now();
    const log = (this._incomingFileLog || []).filter((e) => now - e.at < INCOMING_FILE_WINDOW_MS);
    this._incomingFileLog = log;
    const name = String(originName || '');
    const host = name.includes(':') ? name.slice(0, name.lastIndexOf(':')) : name;
    let total = 0;
    let fromHost = 0;
    for (const e of log) {
      total += e.bytes;
      if (e.host === host) fromHost += e.bytes;
    }
    if (fromHost + bytes > INCOMING_FILE_BYTES_PER_HOST || total + bytes > INCOMING_FILE_BYTES_TOTAL) return false;
    if (!this._documentStoreHasRoom(bytes)) return false;
    log.push({ at: now, host, bytes });
    return true;
  }

  /**
   * Admin-only: plaintext of a document this Hub bought over an inventory HTLC.
   * Uses the key the seller revealed, or `preimageHex` read from the seller's
   * on-chain claim when the reveal never arrived (kept once it checks out).
   * @param {Object} body - { id, adminToken|token, preimageHex? }
   */
  async _openPurchasedDocument (body = {}) {
    const deny = (message) => ({ type: 'OpenPurchasedDocumentResult', status: 'error', message });
    if (!this.setup.verifyAdminToken(body.adminToken || body.token)) return deny('Admin token required.');
    const documentId = this._normalizeDocumentId(body.id || body.documentId);
    if (!documentId || /[\\/]/.test(documentId)) return deny('id is required.');
    let doc = null;
    try {
      const raw = this.fs.readFile(`documents/${documentId}.json`);
      doc = raw ? JSON.parse(raw) : null;
    } catch (_) {}
    if (!doc || !doc.contentBase64) return deny('document not held here');
    if (!doc.htlcFileV1) return deny('document was not bought over an inventory HTLC');
    if (body.preimageHex) await this._acceptHtlcKeyReveal({ documentId, preimageHex: body.preimageHex });
    const key = documentContentKey.readContentKey(this.fs, documentId);
    if (!key) return deny('no content key yet: wait for the seller\'s reveal, or pass preimageHex from its claim');
    let plaintext;
    if (documentFileShare.isPerBlobHeader(doc.htlcFileV1)) {
      if (!Array.isArray(doc.parts)) return deny('delivery is missing its per-blob parts');
      try {
        plaintext = this._openPerBlobDocument(doc, key, documentId);
      } catch (err) {
        return deny(err && err.message ? err.message : 'decrypt failed');
      }
    } else {
      const opened = documentContentKey.openWithClaimPreimage({
        ciphertext: Buffer.from(doc.contentBase64, 'base64'),
        preimageHex: key.toString('hex'),
        paymentHashHex: doc.htlcFileV1.paymentHashHex,
        iv: doc.htlcFileV1.iv
      });
      if (!opened.ok) return deny(opened.error || 'decrypt failed');
      plaintext = opened.plaintext;
    }
    return {
      type: 'OpenPurchasedDocumentResult',
      status: 'success',
      document: {
        id: documentId,
        name: doc.name,
        mime: doc.mime || 'application/octet-stream',
        size: plaintext.length,
        sha256: crypto.createHash('sha256').update(plaintext).digest('hex'),
        contentBase64: plaintext.toString('base64')
      }
    };
  }

  /**
   * Buyer purchases survive restarts: a funded HTLC the seller never delivered
   * is money the buyer takes back only while it remembers the quote.
   * @private
   */
  _loadInventoryPurchases () {
    if (!this._inventoryPurchases) this._inventoryPurchases = new Map();
    if (this._inventoryPurchasesLoaded) return;
    this._inventoryPurchasesLoaded = true;
    try {
      const raw = this.fs && typeof this.fs.readFile === 'function' ? this.fs.readFile('bitcoin/inventory-purchases.json') : null;
      if (!raw) return;
      const j = JSON.parse(raw);
      const saved = j && j.purchases && typeof j.purchases === 'object' ? j.purchases : {};
      for (const [k, v] of Object.entries(saved)) {
        if (v && typeof v === 'object' && !this._inventoryPurchases.has(k)) this._inventoryPurchases.set(k, v);
      }
    } catch (_) {
      /* missing or invalid file */
    }
  }

  /** @private */
  _persistInventoryPurchases () {
    try {
      if (!this.fs || typeof this.fs.publish !== 'function') return;
      this.fs.publish('bitcoin/inventory-purchases.json', { purchases: Object.fromEntries(this._inventoryPurchases), updatedAt: Date.now() });
    } catch (e) {
      console.warn('[HUB] bitcoin/inventory-purchases.json persist failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * The Hub identity key's 32-byte private key, checked against `pubkey`.
   * @param {Buffer} pubkey compressed key the HTLC leaf names
   * @returns {Buffer|null}
   * @private
   */
  _htlcSigningKey (pubkey) {
    const key = this.agent && this.agent.key;
    const priv = key && key.keypair && typeof key.keypair.getPrivate === 'function'
      ? key.keypair.getPrivate('bytes')
      : null;
    if (!priv || !Buffer.isBuffer(priv) || priv.length !== 32 || !pubkey) return null;
    const signer = Htlc.signerFromPriv32(priv);
    return Buffer.compare(signer.publicKey, pubkey) === 0 ? priv : null;
  }

  /**
   * Admin-only buyer payment for an inventory HTLC quote. The quote is rebuilt
   * from the seller's key, the payment hash, the lock, and this Hub's own refund
   * key; a seller-supplied address that doesn't match is never paid.
   * @param {Object} body - { settlementId | documentId, adminToken, maxSats?, feeRateSatVb? }
   */
  async _payInventoryHtlc (body = {}) {
    const deny = (message) => ({ type: 'PayInventoryHtlcResult', status: 'error', message });
    if (!this.setup.verifyAdminToken(body.adminToken || body.token)) return deny('Admin token required.');
    const salesRefusal = this._documentSalesRefusal();
    if (salesRefusal) return deny(salesRefusal);
    const settlementId = String(body.settlementId || '').trim();
    const documentId = this._normalizeDocumentId(body.documentId || body.id);
    if (!settlementId && !documentId) return deny('settlementId or documentId is required.');
    this._loadInventoryPurchases();
    if (settlementId && this._inventoryPurchases.has(settlementId)) {
      return { type: 'PayInventoryHtlcResult', status: 'success', message: 'Already paid.', purchase: this._inventoryPurchases.get(settlementId) };
    }
    const found = documentInventoryMarket.listOffers(this._documentOffersMap())
      .filter((o) => o && ((o.htlc && o.htlc.settlementId) || (settlementId && Array.isArray(o.earlierQuotes))) &&
        (!documentId || this._normalizeDocumentId(o.documentId || o.sha256) === documentId))
      .map((o) => ({
        offer: o,
        htlc: o.htlc && (!settlementId || o.htlc.settlementId === settlementId)
          ? o.htlc
          : (settlementId && Array.isArray(o.earlierQuotes) ? o.earlierQuotes : []).find((q) => q && q.settlementId === settlementId)
      }))
      .filter((c) => c.htlc)
      .sort((a, b) => (Date.parse(b.offer.receivedAt) || 0) - (Date.parse(a.offer.receivedAt) || 0))[0];
    if (!found) return deny('No HTLC quote for that document; ask the seller with RequestPeerInventory first.');
    const offer = found.offer;
    const h = found.htlc;
    if (this._inventoryPurchases.has(h.settlementId)) {
      return { type: 'PayInventoryHtlcResult', status: 'success', message: 'Already paid.', purchase: this._inventoryPurchases.get(h.settlementId) };
    }
    const amountSats = Math.round(Number(h.amountSats));
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) return deny('The quote has no amount.');
    const listed = Math.round(Number(offer.purchasePriceSats));
    if (listed > 0 && amountSats !== listed) return deny(`The quote asks ${amountSats} sats but the listing says ${listed}.`);
    const maxSats = Number(body.maxSats);
    if (Number.isFinite(maxSats) && maxSats > 0 && amountSats > maxSats) return deny(`The quote asks ${amountSats} sats, over the ${maxSats} allowed.`);
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return deny('Bitcoin service unavailable.');
    const refundPubkey = this._sellerHtlcPubkeyCompressed();
    if (!refundPubkey) return deny('This Hub has no key for the refund path.');
    const check = Htlc.validateOffer({
      network: bitcoin.network || 'regtest',
      claimPubkey: h.sellerPublicKeyHex,
      refundPubkey,
      paymentHash: h.paymentHashHex,
      refundLocktime: Number(h.refundLockHeight),
      paymentAddress: h.paymentAddress
    });
    if (!check.ok) return deny(`The quote is not an HTLC this Hub can refund: ${check.error}`);
    let tip;
    try {
      tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
    } catch (e) {
      return deny(`getblockcount failed: ${e && e.message ? e.message : e}`);
    }
    if (!Number.isFinite(tip) || Number(h.refundLockHeight) - tip < INVENTORY_HTLC_MIN_PAY_BLOCKS) {
      return deny(`The quote's refund lock (block ${h.refundLockHeight}, tip ${tip}) is too close; ask the seller again.`);
    }
    const docId = this._normalizeDocumentId(offer.documentId || offer.sha256);
    let txid;
    try {
      txid = await this._hubWalletSend({
        address: h.paymentAddress,
        amountSats,
        feeRateSatVb: Number(body.feeRateSatVb) > 0 ? Number(body.feeRateSatVb) : 2,
        label: 'inventory_htlc',
        meta: { documentId: docId, settlementId: h.settlementId, phase: 'fund' }
      });
    } catch (e) {
      return deny(e && e.message ? e.message : 'payment failed');
    }
    let fundedTxHex = null;
    try {
      const tx = await bitcoin._makeWalletRequest('gettransaction', [txid], bitcoin.walletName);
      if (tx && typeof tx.hex === 'string') fundedTxHex = tx.hex;
    } catch (_) {}
    const purchase = {
      settlementId: h.settlementId,
      documentId: docId,
      name: offer.name || null,
      seller: offer.peerAlias || offer.peerAddress || offer.peerPubkey || null,
      sellerPublicKeyHex: h.sellerPublicKeyHex,
      paymentAddress: h.paymentAddress,
      paymentHashHex: h.paymentHashHex,
      refundLockHeight: Number(h.refundLockHeight),
      amountSats,
      fundedTxid: txid,
      fundedTxHex,
      paidAt: Date.now(),
      status: 'PAID'
    };
    this._inventoryPurchases.set(h.settlementId, purchase);
    this._persistInventoryPurchases();
    return { type: 'PayInventoryHtlcResult', status: 'success', purchase };
  }

  /**
   * Admin-only buyer refund of an unclaimed inventory HTLC after its lock height.
   * @param {Object} body - { settlementId, adminToken, toAddress?, feeSats? }
   */
  async _refundInventoryHtlc (body = {}) {
    const deny = (message) => ({ type: 'RefundInventoryHtlcResult', status: 'error', message });
    if (!this.setup.verifyAdminToken(body.adminToken || body.token)) return deny('Admin token required.');
    const settlementId = String(body.settlementId || '').trim();
    if (!settlementId) return deny('settlementId is required.');
    this._loadInventoryPurchases();
    const p = this._inventoryPurchases.get(settlementId);
    if (!p) return deny('No purchase with that settlementId on this Hub.');
    if (p.refundTxid) return { type: 'RefundInventoryHtlcResult', status: 'success', message: 'Already refunded.', purchase: p };
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return deny('Bitcoin service unavailable.');
    let tip;
    try {
      tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
    } catch (e) {
      return deny(`getblockcount failed: ${e && e.message ? e.message : e}`);
    }
    if (!Htlc.refundMature(tip, p.refundLockHeight)) {
      return deny(`The refund path opens at block ${p.refundLockHeight}; the tip is ${tip} (${p.refundLockHeight - tip} more).`);
    }
    const refundPubkey = this._sellerHtlcPubkeyCompressed();
    const priv = this._htlcSigningKey(refundPubkey);
    if (!priv) return deny('This Hub\'s key cannot sign the refund leaf.');
    let htlc;
    try {
      htlc = new Htlc({
        network: bitcoin.network || 'regtest',
        claimPubkey: p.sellerPublicKeyHex,
        refundPubkey,
        paymentHash: p.paymentHashHex,
        refundLocktime: p.refundLockHeight
      });
    } catch (e) {
      return deny(e && e.message ? e.message : 'HTLC rebuild failed');
    }
    if (htlc.address !== p.paymentAddress) return deny('The saved purchase does not match this Hub\'s refund key.');
    let rawHex = p.fundedTxHex || null;
    if (!rawHex) {
      try {
        rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [p.fundedTxid, false]);
      } catch (e) {
        return deny(e && e.message ? e.message : 'getrawtransaction failed');
      }
    }
    const dest = String(body.toAddress || body.destinationAddress || '').trim() || await this._inventoryHtlcPayoutAddress(bitcoin);
    let signed;
    try {
      const bundle = htlc.prepareRefund({ fundedTxHex: rawHex, destinationAddress: dest, feeSats: Number(body.feeSats || 1000) });
      signed = Htlc.signRefund(bundle, priv);
    } catch (e) {
      return deny(e && e.message ? e.message : 'Failed to build the refund.');
    }
    let refundTxid;
    try {
      refundTxid = await bitcoin._makeRPCRequest('sendrawtransaction', [signed.txHex]);
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      if (/missingorspent|missing-inputs|inputs-missing/i.test(message)) {
        return deny('The HTLC is already spent: the seller claimed it, so its claim transaction carries the content key (open with --preimage).');
      }
      return deny(message);
    }
    p.refundTxid = refundTxid;
    p.refundedAt = Date.now();
    p.status = 'REFUNDED';
    this._persistInventoryPurchases();
    try {
      this._mergePersistedTxLabel(refundTxid, 'inventory_htlc_refund', { documentId: p.documentId, settlementId, phase: 'buyer_refund' });
    } catch (_) {}
    return { type: 'RefundInventoryHtlcResult', status: 'success', settlementId, refundTxid, toAddress: dest, purchase: p };
  }

  /** Admin-only: this Hub's inventory purchases, newest first. */
  _listInventoryPurchases (body = {}) {
    if (!this.setup.verifyAdminToken(body.adminToken || body.token)) {
      return { type: 'ListInventoryPurchasesResult', status: 'error', message: 'Admin token required.' };
    }
    this._loadInventoryPurchases();
    const purchases = [...this._inventoryPurchases.values()]
      .map(({ fundedTxHex, ...rest }) => rest)
      .sort((a, b) => (b.paidAt || 0) - (a.paidAt || 0));
    return { type: 'ListInventoryPurchasesResult', status: 'success', purchases };
  }

  async _sendDocumentToPeerAddress (address, docOrId, fileRelayMeta = null, htlcEncrypt = null) {
    if (!address || !this.agent.connections[address]) {
      return { status: 'error', message: 'peer not connected' };
    }

    let doc = null;
    if (docOrId && typeof docOrId === 'object' && docOrId.contentBase64) {
      doc = docOrId;
    } else {
      const docIdNorm = this._normalizeDocumentId(docOrId);
      if (!docIdNorm) return { status: 'error', message: 'document id required' };
      try {
        const raw = this.fs.readFile(`documents/${docIdNorm}.json`);
        if (!raw) return { status: 'error', message: 'document not found' };
        doc = JSON.parse(raw);
      } catch (e) {
        return { status: 'error', message: e && e.message ? e.message : 'document read failed' };
      }
    }
    if (!doc || !doc.contentBase64) return { status: 'error', message: 'document content missing' };

    let buf = Buffer.from(doc.contentBase64, 'base64');
    const sizeErr = this._validateDocumentSize(buf);
    if (sizeErr) return sizeErr;

    /** @type {Object|null} `htlcFileV1` (see documentFileShare.buildFileShareFrames) */
    let htlcFileV1Header = null;
    let sealedParts = null;
    if (htlcEncrypt && htlcEncrypt.preimage32) {
      const preimageBuf = Buffer.isBuffer(htlcEncrypt.preimage32)
        ? htlcEncrypt.preimage32
        : Buffer.from(String(htlcEncrypt.preimage32), 'hex');
      if (preimageBuf.length !== 32) {
        return { status: 'error', message: 'HTLC preimage must be 32 bytes.' };
      }
      // Sealed-at-rest: content is already AES-GCM ciphertext; send as-is (do not double-encrypt).
      if (documentContentKey.isSealedDocument(doc) && doc.encryption.perBlob) {
        const meta = this._perBlobShareMeta(doc, preimageBuf);
        if (meta.error) return { status: 'error', message: meta.error };
        htlcFileV1Header = meta.header;
        sealedParts = meta.sealedParts;
      } else if (documentContentKey.isSealedDocument(doc) && doc.encryption.iv) {
        htlcFileV1Header = {
          v: 1,
          iv: String(doc.encryption.iv),
          paymentHashHex: documentContentKey.paymentHashHexFromKey(preimageBuf)
        };
      } else {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', preimageBuf, iv);
        const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
        const tag = cipher.getAuthTag();
        buf = Buffer.concat([enc, tag]);
        htlcFileV1Header = {
          v: 1,
          iv: iv.toString('base64'),
          paymentHashHex: crypto.createHash('sha256').update(preimageBuf).digest('hex')
        };
      }
    }

    let relayExtras = null;
    if (fileRelayMeta && fileRelayMeta.deliveryFabricId) {
      let ttl = Number(fileRelayMeta.fileRelayTtl);
      if (!Number.isFinite(ttl) || ttl <= 0) ttl = INVENTORY_FILE_RELAY_TTL;
      ttl = Math.min(16, Math.max(1, Math.round(ttl)));
      relayExtras = {
        deliveryFabricId: String(fileRelayMeta.deliveryFabricId).trim(),
        fileRelayTtl: ttl
      };
    }

    let share;
    try {
      share = documentFileShare.buildFileShareFrames(buf, {
        documentId: doc.id || doc.sha256,
        actorId: this.agent.identity.id,
        fileName: doc.name,
        mime: doc.mime || 'application/octet-stream',
        size: doc.size,
        sha256: doc.sha256 || doc.id,
        created: doc.created || new Date().toISOString(),
        htlcFileV1: htlcFileV1Header,
        sealedParts,
        relay: relayExtras
      });
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : 'file share failed' };
    }
    // An editable document's version travels with its history (direct sends only).
    if (!relayExtras) {
      try {
        this._sendDocumentProvenanceToPeer(address, doc.id || doc.sha256);
      } catch (err) {
        if (this.settings && this.settings.debug) console.warn('[HUB:DOCUMENTS] provenance not sent:', err && err.message ? err.message : err);
      }
    }
    // Peers drop JSON P2P_FILE_SEND bodies; send each frame as fields.
    for (const frame of share.frames) {
      const body = typeof frame === 'string' ? JSON.parse(frame) : frame;
      this._sendMessageToPeer(address, Message.fromLegacyBody('P2P_FILE_SEND', body));
    }

    this.recordActivity({
      type: 'Send',
      object: {
        type: 'Document',
        id: doc.id,
        name: doc.name,
        mime: doc.mime || 'application/octet-stream',
        size: doc.size,
        sha256: doc.sha256 || doc.id,
        merkleRootHex: share.merkleRootHex,
        blobTotal: share.blobTotal
      },
      target: address
    });

    return {
      status: 'success',
      document: { id: doc.id, name: doc.name },
      merkleRootHex: share.merkleRootHex,
      blobTotal: share.blobTotal
    };
  }

  async _attachHtlcToInventoryItems (items, message, htlcDirectConn, requesterFabricId, relayReturnHop = null) {
    const obj = (message && message.object) || {};
    if (this._documentSalesRefusal()) return items;

    const buyerHex = String(obj.buyerRefundPublicKey || '').trim();
    if (!buyerHex || !/^[0-9a-fA-F]{66}$/.test(buyerHex)) return items;

    const buyerBuf = Buffer.from(buyerHex, 'hex');
    if (buyerBuf.length !== 33 || (buyerBuf[0] !== 0x02 && buyerBuf[0] !== 0x03)) return items;

    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return items;

    const sellerPub = this._sellerHtlcPubkeyCompressed();
    if (!sellerPub || sellerPub.length !== 33) {
      console.warn('[HUB] inventory HTLC skipped: no seller compressed pubkey from agent key.');
      return items;
    }

    let lockBlocks = Number(obj.htlcLocktimeBlocks);
    if (!Number.isFinite(lockBlocks) || lockBlocks <= 0) lockBlocks = 144;
    lockBlocks = Math.min(Math.max(Math.round(lockBlocks), 36), 10000);

    let height = 0;
    try {
      height = await bitcoin._makeRPCRequest('getblockcount', []);
    } catch (e) {
      console.warn('[HUB] inventory HTLC: getblockcount failed:', e && e.message ? e.message : e);
      return items;
    }
    const refundHeight = height + lockBlocks;
    const globalAmt = Number(obj.htlcAmountSats || 0);
    const netName = bitcoin.network || 'regtest';

    this._pruneInventoryHtlcSettlements();

    const results = await Promise.all(items.map(async (meta) => {
      if (!meta || !meta.id) return meta;
      const amt = Number(meta.purchasePriceSats || globalAmt || 0);
      if (!Number.isFinite(amt) || amt <= 0) return meta;

      const docIdNorm = this._normalizeDocumentId(meta.id);
      let raw;
      try {
        raw = this.fs.readFile(`documents/${docIdNorm}.json`);
      } catch (e) {
        return meta;
      }
      if (!raw) return meta;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        return meta;
      }
      if (!parsed.contentBase64) return meta;
      let contentBuffer;
      try {
        contentBuffer = Buffer.from(parsed.contentBase64, 'base64');
      } catch (e) {
        return meta;
      }
      const sizeErr = this._validateDocumentSize(contentBuffer);
      if (sizeErr) return meta;

      // Prefer content-key K (sealed priced docs); else DocumentPublish envelope hash (legacy).
      let paymentHash;
      let contentKey = null;
      try {
        contentKey = documentContentKey.readContentKey(this.fs, docIdNorm);
        const resolved = documentPaymentHash.resolveDocumentContentHashHex({
          documentId: docIdNorm,
          parsed,
          contentKey: contentKey || undefined,
          sealed: !!(contentKey && documentContentKey.isSealedDocument(parsed))
        });
        paymentHash = Buffer.from(resolved.contentHashHex, 'hex');
        meta.contentHash = resolved.contentHashHex;
        meta.contentHashHex = resolved.contentHashHex;
        meta.binding = resolved.binding;
      } catch (e) {
        console.warn('[HUB] inventory HTLC: payment hash resolve failed:', e && e.message ? e.message : e);
        return meta;
      }
      if (!contentKey) {
        console.warn('[HUB] inventory HTLC skipped: no content key to reveal for', docIdNorm);
        return meta;
      }
      let built;
      try {
        built = new Htlc({
          network: netName,
          claimPubkey: sellerPub,
          refundPubkey: buyerBuf,
          paymentHash,
          refundLocktime: refundHeight
        });
      } catch (err) {
        console.error('[HUB] inventory HTLC build failed:', err);
        return meta;
      }

      const settlementId = crypto.randomBytes(16).toString('hex');
      const fundingHints = built.fundingHints({
        amountSats: Math.round(amt),
        label: `Fabric doc ${meta.id.slice(0, 12)}…`
      });

      this._inventoryHtlcById.set(settlementId, {
        settlementId,
        documentId: meta.id,
        preimageHex: contentKey.toString('hex'),
        paymentHashHex: paymentHash.toString('hex'),
        paymentAddress: built.address,
        amountSats: Math.round(amt),
        requesterConnection: htlcDirectConn || null,
        requesterFabricId: requesterFabricId || null,
        relayReturnHop: relayReturnHop || null,
        refundLockHeight: refundHeight,
        quoteHeight: height,
        createdAt: Date.now(),
        status: 'AWAITING_FUNDING',
        fundedTxid: null,
        claimScriptHex: built.claimScript.toString('hex'),
        refundScriptHex: built.refundScript.toString('hex'),
        numsInternalPubkeyHex: TAPROOT_INTERNAL_NUMS.toString('hex'),
        sellerPublicKeyHex: sellerPub.toString('hex')
      });

      return {
        ...meta,
        htlc: {
          kind: 'P2TR_SCRIPT_PATH',
          settlementId,
          paymentAddress: built.address,
          paymentHashHex: paymentHash.toString('hex'),
          amountSats: Math.round(amt),
          amountBtc: fundingHints.amountBtc,
          bitcoinUri: fundingHints.bitcoinUri,
          refundLockHeight: refundHeight,
          locktimeDeltaBlocks: lockBlocks,
          sellerPublicKeyHex: sellerPub.toString('hex'),
          note: 'Fund this Taproot output for the agreed amount (BIP21 URI when supported). After confirmation the seller pushes ciphertext and reveals the AES decryption key (HTLC preimage) to the buyer. For priced sealed documents the preimage is the content key K. Buyer refund path: CLTV after refundLockHeight. See INVENTORY_HTLC_ONCHAIN.md.',
          walletHint: 'Send to paymentAddress with at least amountSats; many wallets accept bitcoin: Taproot URIs. Fee is separate from invoice amount.'
        }
      };
    }));
    if (results.some((item) => item && item.htlc)) {
      this._pruneInventoryHtlcSettlements();
      this._persistInventoryHtlcSettlements();
    }
    return results;
  }

  async _confirmInventoryHtlcPayment (body = {}) {
    const settlementId = String(body.settlementId || '').trim();
    // Every result names the settlement it answers, so a page shows only its own.
    const _htlcResult = (obj) => Object.assign({ type: 'ConfirmInventoryHtlcPaymentResult' }, settlementId ? { settlementId } : {}, obj);

    const txid = String(body.txid || '').trim();
    if (!settlementId || !txid) {
      return _htlcResult({ status: 'error', message: 'settlementId and txid are required.' });
    }

    this._loadInventoryHtlcSettlements();
    const s = this._inventoryHtlcById.get(settlementId);
    if (!s) return _htlcResult({ status: 'error', message: 'Unknown or expired HTLC settlement.' });
    if (s.status === 'COMPLETED') {
      return _htlcResult({
        status: 'success',
        message: 'Already completed.',
        documentId: s.documentId,
        settlementId,
        txid: s.fundedTxid,
        keyRevealed: true
      });
    }

    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return _htlcResult({ status: 'error', message: 'Bitcoin service unavailable.' });

    // Delivering this late hands the buyer the file with time to refund before the claim confirms.
    let tip;
    try {
      tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
    } catch (e) {
      return _htlcResult({ status: 'error', message: `getblockcount failed: ${e && e.message ? e.message : e}` });
    }
    if (!Number.isFinite(tip) || tip >= Number(s.refundLockHeight) - INVENTORY_HTLC_CLAIM_MARGIN_BLOCKS) {
      return _htlcResult({
        status: 'error',
        message: `Too close to the refund lock (block ${s.refundLockHeight}, tip ${tip}) to claim in time; not delivering. The buyer can refund after the lock.`,
        settlementId,
        documentId: s.documentId
      });
    }

    const newFunding = s.status !== 'FUNDED_PENDING_SEND' || s.fundedTxid !== txid;
    if (newFunding) {
      // Quotes for one document at one lock height share an address; one coin pays for one sale.
      for (const other of this._inventoryHtlcById.values()) {
        if (other && other !== s && other.fundedTxid === txid && other.paymentAddress === s.paymentAddress) {
          return _htlcResult({ status: 'error', message: 'That payment already paid for another settlement.', settlementId, documentId: s.documentId });
        }
      }
    }
    // Checked every time: a recorded payment may since have been replaced, or gained confirmations.
    // A payment out of the mempool is looked for block by block; for one already recorded, only the
    // blocks since the last check (each new block retries it, and a replaced one never turns up).
    const quoteFloor = Number.isFinite(Number(s.quoteHeight)) ? Number(s.quoteHeight) : Number(s.refundLockHeight) - 144;
    const scannedTo = Number(s.paymentScannedHeight);
    const fromHeight = !newFunding && Number.isFinite(scannedTo) ? Math.max(quoteFloor, scannedTo - 1) : quoteFloor;
    const paid = await this._l1PaymentVerificationDetail(bitcoin, txid, s.paymentAddress, s.amountSats, { fromHeight });
    if (!newFunding || paid.verified) s.paymentScannedHeight = tip;
    if (!paid.verified) {
      return _htlcResult({
        status: 'error',
        message: 'Transaction does not pay the HTLC address for at least the invoice amount (or tx not visible).'
      });
    }
    if (newFunding) {
      s.status = 'FUNDED_PENDING_SEND';
      s.fundedTxid = txid;
      // A pruned node without txindex can't fetch the funding tx once it confirms; keep it for the claim.
      if (paid.hex) s.fundedTxHex = paid.hex;
      this._persistInventoryHtlcSettlements();
      try {
        this._mergePersistedTxLabel(txid, 'inventory_htlc', { documentId: s.documentId, settlementId, phase: 'fund' });
      } catch (_) {}
    }

    const required = this._documentMinPaymentConfirmations();
    const confirmations = Number(paid.confirmations) || 0;
    if (confirmations < required) {
      return _htlcResult({
        status: 'pending',
        message: `Payment seen; delivering after ${required} confirmation${required === 1 ? '' : 's'}.`,
        confirmations,
        required,
        settlementId,
        documentId: s.documentId,
        txid,
        retryWithSameTxid: true
      });
    }

    let addr = null;
    if (s.requesterConnection && this.agent.connections[s.requesterConnection]) {
      addr = s.requesterConnection;
    }
    if (!addr && s.requesterFabricId) {
      addr = this._resolvePeerAddress(s.requesterFabricId);
    }
    let fileRelayMeta = null;
    if (!addr || !this.agent.connections[addr]) {
      if (
        s.relayReturnHop && this.agent.connections[s.relayReturnHop] &&
        s.requesterFabricId
      ) {
        addr = s.relayReturnHop;
        fileRelayMeta = {
          deliveryFabricId: s.requesterFabricId,
          fileRelayTtl: INVENTORY_FILE_RELAY_TTL
        };
      }
    }

    if (!addr || !this.agent.connections[addr]) {
      return _htlcResult({
        status: 'error',
        message: 'Payment verified, but the buyer peer is not connected. Reconnect the same peer (or ensure the relay is online), then call ConfirmInventoryHtlcPayment again with the same txid.',
        funded: true,
        settlementId,
        documentId: s.documentId
      });
    }

    // The block hook and a buyer's own confirm can arrive together; send once.
    if (!this._inventoryHtlcSending) this._inventoryHtlcSending = new Set();
    if (this._inventoryHtlcSending.has(settlementId)) {
      return _htlcResult({ status: 'pending', message: 'Delivery already in progress.', confirmations, required, settlementId, documentId: s.documentId, txid, retryWithSameTxid: true });
    }
    this._inventoryHtlcSending.add(settlementId);
    let sendRes;
    try {
      sendRes = await this._sendDocumentToPeerAddress(addr, s.documentId, fileRelayMeta, {
        preimage32: Buffer.from(s.preimageHex, 'hex')
      });
    } finally {
      this._inventoryHtlcSending.delete(settlementId);
    }
    if (!sendRes || sendRes.status !== 'success') {
      return _htlcResult({
        status: 'error',
        message: (sendRes && sendRes.message) || 'Failed to send document after payment.',
        funded: true,
        settlementId,
        retryWithSameTxid: true
      });
    }

    // Reveal K to the buyer on a separate message (not inside relayed file chunks).
    try {
      this._sendHtlcKeyRevealToPeer(addr, {
        settlementId,
        documentId: s.documentId,
        preimageHex: s.preimageHex,
        paymentHashHex: s.paymentHashHex
      }, fileRelayMeta);
    } catch (revealErr) {
      console.warn('[HUB] HTLC_KEY_REVEAL send failed:', revealErr && revealErr.message ? revealErr.message : revealErr);
    }

    s.status = 'COMPLETED';
    this._persistInventoryHtlcSettlements();
    console.debug('[HUB] INVENTORY HTLC phase 2: sent document + key reveal', s.documentId, 'to', addr, 'txid', txid);
    setImmediate(() => this._claimDeliveredInventoryHtlcs().catch(() => {}));
    return _htlcResult({ status: 'success', settlementId, documentId: s.documentId, txid, keyRevealed: true });
  }

  /**
   * Admin-only: preimage + scripts for seller on-chain claim tooling (see INVENTORY_HTLC_ONCHAIN.md).
   * @param {Object} body - { settlementId, adminToken|token }
   */
  _getInventoryHtlcSellerReveal (body = {}) {
    const token = body.adminToken || body.token;
    const deny = (msg) => ({
      type: 'GetInventoryHtlcSellerRevealResult',
      status: 'error',
      message: msg
    });
    if (!this.setup.verifyAdminToken(token)) return deny('Admin token required.');
    const settlementId = String(body.settlementId || '').trim();
    if (!settlementId) return deny('settlementId is required.');
    this._loadInventoryHtlcSettlements();
    const s = this._inventoryHtlcById.get(settlementId);
    if (!s) return deny('Unknown or expired HTLC settlement.');
    return {
      type: 'GetInventoryHtlcSellerRevealResult',
      status: 'success',
      settlementId,
      documentId: s.documentId,
      preimageHex: s.preimageHex,
      paymentHashHex: s.paymentHashHex,
      paymentAddress: s.paymentAddress,
      amountSats: s.amountSats,
      refundLockHeight: s.refundLockHeight,
      claimScriptHex: s.claimScriptHex,
      refundScriptHex: s.refundScriptHex,
      numsInternalPubkeyHex: s.numsInternalPubkeyHex,
      sellerPublicKeyHex: s.sellerPublicKeyHex,
      htlcStatus: s.status,
      fundedTxid: s.fundedTxid || undefined,
      claimTxid: s.claimTxid || undefined,
      relayReturnHop: s.relayReturnHop || undefined,
      requesterFabricId: s.requesterFabricId || undefined
    };
  }

  /**
   * Admin-only: build, sign (hub Fabric identity key), and broadcast seller claim for a funded inventory HTLC.
   * Params: { settlementId, adminToken|token, toAddress?, destinationAddress?, feeSats? }
   */
  async _claimInventoryHtlcOnChain (body = {}) {
    const deny = (msg) => ({
      type: 'ClaimInventoryHtlcOnChainResult',
      status: 'error',
      message: msg
    });
    const token = body.adminToken || body.token;
    if (!this.setup.verifyAdminToken(token)) return deny('Admin token required.');
    return this._claimInventoryHtlcSettlement(body);
  }

  /**
   * Deliver sales whose payment was seen before it had the confirmations it needs
   * (`documents.minPaymentConfirmations`). Runs on each new block; a sale whose buyer
   * isn't connected waits for the next one, and one too close to its refund lock
   * stays undelivered so the buyer refunds.
   * @returns {Promise<Object[]>} the confirm result per settlement tried
   */
  async _deliverConfirmedHtlcPayments () {
    if (this._inventoryHtlcDelivering) return [];
    this._inventoryHtlcDelivering = true;
    const results = [];
    try {
      this._loadInventoryHtlcSettlements();
      for (const s of [...this._inventoryHtlcById.values()]) {
        if (!s || s.status !== 'FUNDED_PENDING_SEND' || !s.fundedTxid) continue;
        let r;
        try {
          r = await this._confirmInventoryHtlcPayment({ settlementId: s.settlementId, txid: s.fundedTxid });
        } catch (e) {
          r = { status: 'error', settlementId: s.settlementId, message: e && e.message ? e.message : String(e) };
        }
        results.push(r);
        if (r && r.status === 'success') {
          console.debug('[HUB] INVENTORY HTLC delivered after confirmation:', s.settlementId, s.documentId);
        }
      }
    } finally {
      this._inventoryHtlcDelivering = false;
    }
    return results;
  }

  /**
   * Claim every delivered sale not yet claimed. A settlement whose coin is gone
   * (the buyer refunded) or that keeps failing is left for the operator.
   * @returns {Promise<object[]>} claim results
   */
  async _claimDeliveredInventoryHtlcs () {
    if (this._inventoryHtlcClaiming) return [];
    this._inventoryHtlcClaiming = true;
    const results = [];
    try {
      this._loadInventoryHtlcSettlements();
      for (const s of [...this._inventoryHtlcById.values()]) {
        if (!s || !s.claimTxid || !s.claimTxHex || !s.claimToWallet || s.claimConfirmed || s.claimAbandoned) continue;
        try {
          await this._recheckInventoryHtlcClaim(s);
        } catch (e) {
          console.warn('[HUB] INVENTORY HTLC claim recheck failed:', s.settlementId, e && e.message ? e.message : e);
        }
      }
      for (const s of [...this._inventoryHtlcById.values()]) {
        if (!s || s.status !== 'COMPLETED' || !s.fundedTxid || s.claimTxid || s.claimAbandoned) continue;
        const r = await this._claimInventoryHtlcSettlement({ settlementId: s.settlementId });
        results.push(r);
        if (r.status === 'success') continue;
        s.claimAttempts = (Number(s.claimAttempts) || 0) + 1;
        s.claimError = String(r.message || '').slice(0, 200);
        if (/missingorspent|already spent|no usable|does not match/i.test(s.claimError) || s.claimAttempts >= INVENTORY_HTLC_CLAIM_ATTEMPTS) {
          s.claimAbandoned = true;
          console.warn('[HUB] INVENTORY HTLC claim given up:', s.settlementId, s.claimError);
        }
        this._persistInventoryHtlcSettlements();
      }
    } finally {
      this._inventoryHtlcClaiming = false;
    }
    return results;
  }

  /**
   * A new wallet address for an inventory HTLC claim or refund: Taproot, else
   * segwit, else whatever the Bitcoin service gives. Sales are often a few
   * thousand sats, and a legacy input can cost more than that to spend.
   * @private
   */
  async _inventoryHtlcPayoutAddress (bitcoin) {
    if (bitcoin && typeof bitcoin._makeWalletRequest === 'function') {
      if (typeof bitcoin._loadWallet === 'function') {
        try { await bitcoin._loadWallet(bitcoin.walletName); } catch (_) {}
      }
      for (const type of ['bech32m', 'bech32']) {
        try {
          const address = await bitcoin._makeWalletRequest('getnewaddress', ['', type], bitcoin.walletName);
          if (typeof address === 'string' && address) return address;
        } catch (_) {}
      }
    }
    return bitcoin.getUnusedAddress();
  }

  /**
   * Fee for an inventory HTLC claim: the node's estimate for confirming well
   * before the refund lock (a shorter target as the lock nears), at least
   * 1 sat/vB and at most the sale less dust. Without an estimate (regtest),
   * up to 1,000 sats.
   * @param {object} bitcoin Bitcoin service
   * @param {object} s settlement
   * @param {object} [opts] `{ atLeast }` sats, for a replacement
   * @private
   */
  async _inventoryHtlcClaimFeeSats (bitcoin, s, opts = {}) {
    const amount = Number(s.amountSats) || 0;
    const ceiling = Math.max(HTLC_CLAIM_VBYTES, amount - BITCOIN_DUST_SATS);
    let fee = Math.min(1000, ceiling);
    try {
      const tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
      const left = Number(s.refundLockHeight) - tip;
      const target = Math.max(2, Math.min(72, Math.floor(left / 3)));
      const estimate = await bitcoin._makeRPCRequest('estimatesmartfee', [target]);
      const btcPerKvB = estimate && Number(estimate.feerate);
      if (btcPerKvB > 0) fee = Math.ceil(Math.round(btcPerKvB * 1e8) * HTLC_CLAIM_VBYTES / 1000);
    } catch (_) {}
    if (opts.atLeast) fee = Math.max(fee, Number(opts.atLeast));
    return Math.max(HTLC_CLAIM_VBYTES, Math.min(ceiling, fee));
  }

  /**
   * Follow a claim paid to this Hub's wallet until it confirms: rebroadcast it
   * when it drops out of the mempool (or build it again at today's fee when
   * that fails), replace it with a higher fee near the refund lock, and give
   * the sale up when the buyer's refund took the coin.
   * @param {object} s settlement with `claimTxid` and `claimTxHex`
   * @returns {Promise<string|null>} what happened, or null when it can't tell
   * @private
   */
  async _recheckInventoryHtlcClaim (s) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeWalletRequest !== 'function') return null;
    const confirmations = async (txid) => {
      try {
        const tx = await bitcoin._makeWalletRequest('gettransaction', [txid], bitcoin.walletName);
        return Number(tx && tx.confirmations);
      } catch (_) {
        return null;
      }
    };
    const save = () => this._persistInventoryHtlcSettlements();
    const conf = await confirmations(s.claimTxid);
    if (conf == null || !Number.isFinite(conf)) return null;
    if (conf > 0) {
      s.claimConfirmed = true;
      save();
      return 'confirmed';
    }
    if (conf < 0) {
      for (const earlier of s.claimTxidsEarlier || []) {
        if ((await confirmations(earlier)) > 0) {
          s.claimTxidsEarlier = [s.claimTxid].concat(s.claimTxidsEarlier.filter((t) => t !== earlier));
          s.claimTxid = earlier;
          s.claimConfirmed = true;
          save();
          return 'confirmed';
        }
      }
      s.claimAbandoned = true;
      s.claimError = 'The claim conflicts with another spend of the coin (the buyer refunded).';
      save();
      return 'conflicted';
    }
    let inMempool = true;
    try {
      await bitcoin._makeRPCRequest('getmempoolentry', [s.claimTxid]);
    } catch (e) {
      if (!/not in mempool/i.test(String(e && e.message))) return null;
      inMempool = false;
    }
    if (!inMempool) {
      try {
        await bitcoin._makeRPCRequest('sendrawtransaction', [s.claimTxHex]);
        return 'rebroadcast';
      } catch (_) {
        const r = await this._claimInventoryHtlcSettlement({ settlementId: s.settlementId, replace: true });
        if (r.status === 'success') return 'reclaimed';
        if (/missingorspent|already spent/i.test(String(r.message || ''))) {
          s.claimAbandoned = true;
          s.claimError = String(r.message).slice(0, 200);
          save();
          return 'conflicted';
        }
        return null;
      }
    }
    const tip = Number(await bitcoin._makeRPCRequest('getblockcount', []).catch(() => NaN));
    if (!Number.isFinite(tip) || Number(s.refundLockHeight) - tip > INVENTORY_HTLC_CLAIM_BUMP_BLOCKS) return 'waiting';
    if (s.claimBumpHeight === tip) return 'waiting';
    const was = Number(s.claimFeeSats) || 0;
    const feeSats = await this._inventoryHtlcClaimFeeSats(bitcoin, s, { atLeast: was * 2 + HTLC_CLAIM_VBYTES });
    s.claimBumpHeight = tip;
    save();
    if (feeSats <= was) return 'waiting';
    const r = await this._claimInventoryHtlcSettlement({ settlementId: s.settlementId, feeSats, replace: true });
    return r.status === 'success' ? 'bumped' : null;
  }

  /**
   * One claim per settlement at a time: a second caller (the operator while the
   * Hub claims on its own) gets the result of the claim in flight.
   * @private
   */
  _claimInventoryHtlcSettlement (body = {}) {
    const settlementId = String(body.settlementId || '').trim();
    if (!this._inventoryHtlcClaimsInFlight) this._inventoryHtlcClaimsInFlight = new Map();
    const inFlight = this._inventoryHtlcClaimsInFlight.get(settlementId);
    if (settlementId && inFlight) return inFlight;
    const claim = this._claimInventoryHtlcSettlementNow(body).finally(() => {
      this._inventoryHtlcClaimsInFlight.delete(settlementId);
    });
    if (settlementId) this._inventoryHtlcClaimsInFlight.set(settlementId, claim);
    return claim;
  }

  /** @private */
  async _claimInventoryHtlcSettlementNow (body = {}) {
    const deny = (msg) => ({
      type: 'ClaimInventoryHtlcOnChainResult',
      status: 'error',
      message: msg
    });
    const settlementId = String(body.settlementId || '').trim();
    if (!settlementId) return deny('settlementId is required.');
    this._loadInventoryHtlcSettlements();
    const s = this._inventoryHtlcById.get(settlementId);
    if (!s) return deny('Unknown or expired HTLC settlement.');
    if (!s.fundedTxid) return deny('No fundedTxid; verify payment with ConfirmInventoryHtlcPayment first.');
    if (s.claimTxid && !body.replace) {
      return { type: 'ClaimInventoryHtlcOnChainResult', status: 'success', message: 'Already claimed.', settlementId, claimTxid: s.claimTxid, fundedTxid: s.fundedTxid };
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return deny('Bitcoin service unavailable.');
    const key = this.agent && this.agent.key;
    const priv = key && key.keypair && typeof key.keypair.getPrivate === 'function'
      ? key.keypair.getPrivate('bytes')
      : null;
    if (!priv || !Buffer.isBuffer(priv) || priv.length !== 32) {
      return deny('Hub identity key has no usable secp256k1 private key for signing.');
    }
    const sellerHex = this._sellerHtlcPubkeyCompressed();
    if (!sellerHex) return deny('Could not derive seller pubkey from hub key.');
    try {
      const ecpairMod = require('ecpair');
      const ECPairFactory = typeof ecpairMod === 'function' ? ecpairMod : (ecpairMod.default || ecpairMod.ECPairFactory);
      const ecc = require('@fabric/core/types/ecc');
      const kp = ECPairFactory(ecc).fromPrivateKey(priv);
      if (Buffer.compare(kp.publicKey, sellerHex) !== 0) {
        return deny('Hub key does not match settlement sellerPublicKeyHex; refusing to sign.');
      }
    } catch (e) {
      return deny(e && e.message ? e.message : 'Key check failed.');
    }
    let rawHex = s.fundedTxHex || null;
    if (!rawHex) {
      try {
        rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [s.fundedTxid, false]);
      } catch (e) {
        return deny(e && e.message ? e.message : 'getrawtransaction failed.');
      }
    }
    const givenDest = String(body.toAddress || body.destinationAddress || '').trim();
    const dest = givenDest || await this._inventoryHtlcPayoutAddress(bitcoin);
    let tip = null;
    let confirmations = 0;
    try {
      const verbose = await bitcoin._makeRPCRequest('getrawtransaction', [s.fundedTxid, true]);
      confirmations = Number(verbose && verbose.confirmations) || 0;
      tip = Number(await bitcoin._makeRPCRequest('getblockcount', []));
    } catch (e) {
      return deny(e && e.message ? e.message : 'could not read funding confirmations');
    }
    const HtlcGate = require('@fabric/core/types/htlc');
    const refusal = HtlcGate.claimRefusal({
      tipHeight: tip,
      refundLocktime: s.refundLockHeight,
      confirmations
    });
    if (refusal) return deny(refusal);
    const feeSats = Number(body.feeSats) || await this._inventoryHtlcClaimFeeSats(bitcoin, s);
    const claimScript = Buffer.from(s.claimScriptHex, 'hex');
    const refundScript = Buffer.from(s.refundScriptHex, 'hex');
    const preimage = Buffer.from(s.preimageHex, 'hex');
    let bundle;
    try {
      bundle = Htlc.prepareClaimPsbt({
        networkName: bitcoin.network || 'regtest',
        fundedTxHex: rawHex,
        paymentAddress: s.paymentAddress,
        claimScript,
        refundScript,
        preimage32: preimage,
        destinationAddress: dest,
        feeSats,
        tipHeight: tip,
        confirmations,
        refundLocktimeHeight: s.refundLockHeight
      });
    } catch (e) {
      return deny(e && e.message ? e.message : 'Failed to build claim transaction.');
    }
    let txHex;
    try {
      ({ txHex } = Htlc.signClaim(bundle, priv));
    } catch (e) {
      return deny(e && e.message ? e.message : 'Failed to sign claim transaction.');
    }
    let claimTxid;
    try {
      claimTxid = await bitcoin._makeRPCRequest('sendrawtransaction', [txHex]);
    } catch (e) {
      return deny(e && e.message ? e.message : 'sendrawtransaction failed.');
    }
    if (s.claimTxid && s.claimTxid !== claimTxid) {
      s.claimTxidsEarlier = [s.claimTxid].concat(s.claimTxidsEarlier || []).slice(0, 8);
    }
    s.claimTxid = claimTxid;
    s.claimTxHex = txHex;
    s.claimFeeSats = bundle.fee;
    s.claimToWallet = !givenDest;
    this._persistInventoryHtlcSettlements();
    try {
      this._mergePersistedTxLabel(claimTxid, 'inventory_htlc_claim', { documentId: s.documentId, settlementId, phase: 'seller_claim' });
    } catch (_) {}
    console.debug('[HUB] INVENTORY HTLC seller claim broadcast', settlementId, claimTxid);
    return {
      type: 'ClaimInventoryHtlcOnChainResult',
      status: 'success',
      settlementId,
      claimTxid,
      fundedTxid: s.fundedTxid,
      toAddress: dest,
      feeSats: bundle.fee,
      destSats: bundle.destSats
    };
  }

  _documentOfferAllowPublicBroadcast () {
    const b = this.settings.bitcoin || {};
    if (b.publicDocumentOfferBroadcast === true) return true;
    return String(b.network || '').toLowerCase() === 'regtest';
  }

  /**
   * JSON-RPC: relay a signed raw tx to bitcoind. On regtest (or if settings.bitcoin.publicDocumentOfferBroadcast),
   * no admin token; otherwise requires adminToken.
   */
  async _rpcBroadcastSignedTransaction (body = {}) {
    const hex = String(body.signedTxHex || body.txHex || body.hex || '').replace(/\s+/g, '');
    if (!hex) return { status: 'error', message: 'signedTxHex (raw hex) is required.' };
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return { status: 'error', message: 'Bitcoin service unavailable.' };
    if (!this._documentOfferAllowPublicBroadcast()) {
      const token = body.adminToken || body.token;
      if (!this.setup.verifyAdminToken(token)) {
        return { status: 'error', message: 'adminToken required to broadcast (or enable regtest / publicDocumentOfferBroadcast).' };
      }
    }
    const vaultSpend = this._federationVaultSpendSealed(hex);
    if (!vaultSpend.ok) return { status: 'error', message: vaultSpend.error };
    try {
      const txid = await bitcoin._makeRPCRequest('sendrawtransaction', [hex]);
      await this._collectBitcoinStatus({ force: true }).catch(() => {});
      return { type: 'BroadcastSignedTransactionResult', status: 'success', txid };
    } catch (e) {
      return { status: 'error', message: e && e.message ? e.message : String(e) };
    }
  }

  _buildDocumentOfferEscrow (body = {}) {
    try {
      const bitcoin = this._getBitcoinService();
      const networkName = String(
        body.networkName || (bitcoin && bitcoin.network) || 'regtest'
      ).toLowerCase();
      const salesRefusal = this._documentSalesRefusal() ||
        (/^(main|mainnet|livenet|bitcoin)$/.test(networkName) ? 'Priced document sales are not available on mainnet yet.' : null);
      if (salesRefusal) return { type: 'BuildDocumentOfferEscrowResult', status: 'error', message: salesRefusal };
      const delivererPubkeyHex = String(body.delivererPubkeyHex || '').trim();
      const initiatorRefundPubkeyHex = String(body.initiatorRefundPubkeyHex || '').trim();
      const paymentHashHex = String(body.paymentHashHex || '').trim();
      const refundLockHeight = Number(body.refundLockHeight);
      if (!delivererPubkeyHex || !initiatorRefundPubkeyHex || !paymentHashHex) {
        return {
          type: 'BuildDocumentOfferEscrowResult',
          status: 'error',
          message: 'delivererPubkeyHex, initiatorRefundPubkeyHex, and paymentHashHex are required.'
        };
      }
      if (!Number.isFinite(refundLockHeight) || refundLockHeight < 1) {
        return {
          type: 'BuildDocumentOfferEscrowResult',
          status: 'error',
          message: 'refundLockHeight must be a positive block height.'
        };
      }
      const built = documentOfferEscrow.buildDocumentOfferEscrow({
        networkName,
        delivererPubkeyHex,
        initiatorRefundPubkeyHex,
        paymentHashHex,
        refundLockHeight,
        amountSats: Math.round(Number(body.rewardSats || body.amountSats || 0)),
        label: String(body.label || 'document-offer').slice(0, 120)
      });
      return {
        type: 'BuildDocumentOfferEscrowResult',
        status: 'success',
        networkName,
        ...built
      };
    } catch (e) {
      return {
        type: 'BuildDocumentOfferEscrowResult',
        status: 'error',
        message: e && e.message ? e.message : String(e)
      };
    }
  }

  async _rpcVerifyDocumentOfferFunding (body = {}) {
    const txid = String(body.fundingTxid || body.txid || '').trim().toLowerCase();
    const address = String(body.paymentAddress || '').trim();
    const rewardSats = Math.round(Number(body.rewardSats || body.amountSats || 0));
    if (!/^[0-9a-f]{64}$/.test(txid)) {
      return { type: 'VerifyDocumentOfferFundingResult', status: 'error', message: 'fundingTxid must be 64 hex chars.' };
    }
    if (!address) {
      return { type: 'VerifyDocumentOfferFundingResult', status: 'error', message: 'paymentAddress is required.' };
    }
    if (!Number.isFinite(rewardSats) || rewardSats < 1) {
      return { type: 'VerifyDocumentOfferFundingResult', status: 'error', message: 'rewardSats must be a positive integer.' };
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return { type: 'VerifyDocumentOfferFundingResult', status: 'error', message: 'Bitcoin service unavailable.' };
    try {
      const detail = await this._l1PaymentVerificationDetail(bitcoin, txid, address, rewardSats);
      let fundingVout = -1;
      try {
        const rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [txid, false]);
        const bitcoinjs = require('bitcoinjs-lib');
        const tx = bitcoinjs.Transaction.fromHex(rawHex);
        const net = networkForFabricName(bitcoin.network || 'mainnet');
        fundingVout = Htlc.findVout(tx, address, net);
      } catch (_) { /* optional */ }
      return {
        type: 'VerifyDocumentOfferFundingResult',
        status: 'success',
        verified: !!detail.verified,
        confirmations: detail.confirmations,
        inMempool: !!detail.inMempool,
        matchedSats: detail.matchedSats,
        fundingVout: fundingVout >= 0 ? fundingVout : undefined,
        txid,
        address,
        rewardSats
      };
    } catch (e) {
      return {
        type: 'VerifyDocumentOfferFundingResult',
        status: 'error',
        message: e && e.message ? e.message : String(e)
      };
    }
  }

  async _rpcPrepareDocumentOfferDelivererClaimPsbt (body = {}) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) {
      return { type: 'PrepareDocumentOfferDelivererClaimPsbtResult', status: 'error', message: 'Bitcoin service unavailable.' };
    }
    const fundedTxid = String(body.fundingTxid || '').trim();
    const paymentAddress = String(body.paymentAddress || '').trim();
    const claimScriptHex = String(body.claimScriptHex || '').trim();
    const refundScriptHex = String(body.refundScriptHex || '').trim();
    const preimageHex = String(body.preimageHex || body.revealedPreimageHex || '').trim().replace(/^0x/i, '');
    const destinationAddress = String(body.destinationAddress || body.toAddress || '').trim();
    const feeSats = Math.max(1, Math.round(Number(body.feeSats || 1000)));
    if (!/^[0-9a-f]{64}$/i.test(fundedTxid) || !paymentAddress || !claimScriptHex || !refundScriptHex) {
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'error',
        message: 'fundingTxid, paymentAddress, claimScriptHex, and refundScriptHex are required.'
      };
    }
    if (!/^[0-9a-f]{64}$/i.test(preimageHex)) {
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'error',
        message: 'preimageHex must be 64 hex characters (32 bytes).'
      };
    }
    if (!destinationAddress) {
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'error',
        message: 'destinationAddress is required.'
      };
    }
    let rawHex;
    try {
      rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [fundedTxid, false]);
    } catch (e) {
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'error',
        message: e && e.message ? e.message : 'getrawtransaction failed.'
      };
    }
    try {
      const bundle = Htlc.prepareClaimPsbt({
        networkName: bitcoin.network || 'mainnet',
        fundedTxHex: rawHex,
        paymentAddress,
        claimScript: Buffer.from(claimScriptHex, 'hex'),
        refundScript: Buffer.from(refundScriptHex, 'hex'),
        preimage32: Buffer.from(preimageHex, 'hex'),
        destinationAddress,
        feeSats
      });
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'success',
        psbtBase64: bundle.psbt.toBase64(),
        feeSats: bundle.fee,
        destSats: bundle.destSats,
        inputSats: bundle.inputSats,
        fundingVout: bundle.vout
      };
    } catch (e) {
      return {
        type: 'PrepareDocumentOfferDelivererClaimPsbtResult',
        status: 'error',
        message: e && e.message ? e.message : String(e)
      };
    }
  }

  async _rpcPrepareDocumentOfferInitiatorRefundPsbt (body = {}) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) {
      return { type: 'PrepareDocumentOfferInitiatorRefundPsbtResult', status: 'error', message: 'Bitcoin service unavailable.' };
    }
    const fundedTxid = String(body.fundingTxid || '').trim();
    const paymentAddress = String(body.paymentAddress || '').trim();
    const claimScriptHex = String(body.claimScriptHex || '').trim();
    const refundScriptHex = String(body.refundScriptHex || '').trim();
    const refundLockHeight = Number(body.refundLockHeight);
    const destinationAddress = String(body.destinationAddress || body.toAddress || '').trim();
    const feeSats = Math.max(1, Math.round(Number(body.feeSats || 1000)));
    if (!/^[0-9a-f]{64}$/i.test(fundedTxid) || !paymentAddress || !claimScriptHex || !refundScriptHex) {
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'error',
        message: 'fundingTxid, paymentAddress, claimScriptHex, and refundScriptHex are required.'
      };
    }
    if (!Number.isFinite(refundLockHeight) || refundLockHeight < 1) {
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'error',
        message: 'refundLockHeight is required.'
      };
    }
    if (!destinationAddress) {
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'error',
        message: 'destinationAddress is required.'
      };
    }
    let chainTip = Number(body.chainTipHeight);
    if (!Number.isFinite(chainTip)) {
      try {
        const info = await bitcoin._makeRPCRequest('getblockchaininfo', []);
        chainTip = info && Number(info.blocks);
      } catch (_) {
        chainTip = NaN;
      }
    }
    let rawHex;
    try {
      rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [fundedTxid, false]);
    } catch (e) {
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'error',
        message: e && e.message ? e.message : 'getrawtransaction failed.'
      };
    }
    try {
      const bundle = Htlc.prepareRefundPsbt({
        networkName: bitcoin.network || 'mainnet',
        fundedTxHex: rawHex,
        paymentAddress,
        claimScript: Buffer.from(claimScriptHex, 'hex'),
        refundScript: Buffer.from(refundScriptHex, 'hex'),
        refundLocktimeHeight: refundLockHeight,
        destinationAddress,
        feeSats
      });
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'success',
        psbtBase64: bundle.psbt.toBase64(),
        feeSats: bundle.fee,
        destSats: bundle.destSats,
        inputSats: bundle.inputSats,
        locktime: bundle.locktime,
        chainTipHeight: Number.isFinite(chainTip) ? chainTip : undefined,
        refundValidOnChain: Number.isFinite(chainTip) ? chainTip >= refundLockHeight : undefined
      };
    } catch (e) {
      return {
        type: 'PrepareDocumentOfferInitiatorRefundPsbtResult',
        status: 'error',
        message: e && e.message ? e.message : String(e)
      };
    }
  }

  /**
   * HTTP JSON-RPC for the same method set as WebSocket `JSONCall` (`this.http._registerMethod`).
   * Registered as an explicit route so `POST /services/rpc` is not handled by the SPA `POST /*`
   * resource path (which would return 500 for unknown POST /services/...).
   */
  /**
   * Whether an HTTP JSON-RPC call gets loopback privileges (such as `CreateDocument` `filePath`
   * ingest). A page on another site that reaches 127.0.0.1 (CORS is `*`) is a loopback socket
   * too, so only same-origin or non-browser callers count.
   * @param {Object} req Express request
   * @returns {boolean}
   */
  _isLocalRpcRequest (req) {
    return isTrustedLoopbackRequest(req, { allowedHosts: this._loopbackAllowedHosts || [] }) &&
      !isCrossOriginRead(req);
  }

  async _handleHttpJsonRpcRequest (req, res) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const method = typeof body.method === 'string' ? body.method : '';
    const rawParams = body.params;
    const paramArray = rawParams === undefined || rawParams === null
      ? []
      : (Array.isArray(rawParams) ? rawParams : [rawParams]);
    const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;

    if (!method) {
      res.setHeader('Content-Type', 'application/json');
      return res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: 'method required' }, id });
    }

    const fn = this.http.methods && this.http.methods[method];
    if (!fn) {
      res.setHeader('Content-Type', 'application/json');
      return res.status(404).json({ jsonrpc: '2.0', error: { code: -32601, message: `Method not found: ${method}` }, id });
    }

    const isLocal = this._isLocalRpcRequest(req);
    // Same calling convention as @fabric/http `_handleCall`: `withContext` methods get the context first.
    const options = (this.http._methodOptions && this.http._methodOptions[method]) || {};
    const args = options.withContext
      ? [{ passport: req.passportSession || null, transportAuthorized: false, connection: null }].concat(paramArray)
      : paramArray;
    try {
      const result = await _rpcHttpLocalStore.run({ isLocal }, () => Promise.resolve(fn.apply(this.http, args)));
      res.setHeader('Content-Type', 'application/json');
      if (body.jsonrpc === '2.0') {
        return res.status(200).json({ jsonrpc: '2.0', result, id });
      }
      return res.status(200).json({ result });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      console.error('[HUB] HTTP JSON-RPC error:', method, msg);
      res.setHeader('Content-Type', 'application/json');
      return res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: msg },
        id
      });
    }
  }

  /**
   * Returns minimal public Bitcoin status for global state / GetNetworkStatus.
   * Excludes balance, beacon, blockchain, networkInfo, mempoolInfo, recentBlocks, recentTransactions.
   */
  _normBitcoinChainHeight (heightRaw, blockchain) {
    let n = heightRaw != null && heightRaw !== '' ? Number(heightRaw) : NaN;
    if (!Number.isFinite(n) && blockchain && typeof blockchain === 'object' && blockchain.blocks != null) {
      n = Number(blockchain.blocks);
    }
    return Number.isFinite(n) ? Math.round(n) : undefined;
  }

  /**
   * Removes Hub-wallet-specific fields from {@link _collectBitcoinStatus} for unauthenticated HTTP clients.
   * @param {object} full
   * @returns {object}
   */
  /**
   * Remember which WebSocket registered a WebRTC peer id, for signal routing.
   * An id held by another live connection is refused, also to a caller without one (HTTP
   * JSON-RPC registry clients such as GoonCitizen's cluster mesh), which would otherwise
   * rewrite a browser's listing. With an older `@fabric/http` that passes no `connection`
   * at all, nothing is bound.
   * @param {string} peerId
   * @param {Object} [context] `withContext` call context
   * @returns {{ ok: boolean, message?: string }}
   */
  _bindWebRtcSignalConnection (peerId, context) {
    const connection = context && context.connection;
    if (!this._webrtcSignalConnections) this._webrtcSignalConnections = new Map();
    const held = this._webrtcSignalConnections.get(peerId);
    if (!connection) {
      if (held && held.readyState === 1) return { ok: false, message: 'peerId is registered by another connection' };
      return { ok: true };
    }
    if (held && held !== connection && held.readyState === 1) {
      return { ok: false, message: 'peerId is registered by another connection' };
    }
    if (held !== connection) {
      this._webrtcSignalConnections.set(peerId, connection);
      if (typeof connection.once === 'function') {
        connection.once('close', () => {
          if (this._webrtcSignalConnections.get(peerId) === connection) this._webrtcSignalConnections.delete(peerId);
        });
      }
    }
    return { ok: true };
  }

  /**
   * Deliver a WebRTC signal to the connection that registered `toPeerId`.
   * @param {Object} context `withContext` call context
   * @param {string} fromPeerId
   * @param {string} toPeerId
   * @param {Message} msg
   * @returns {{ status: string, message?: string }}
   */
  _relayWebRtcSignal (context, fromPeerId, toPeerId, msg) {
    if (!context || !('connection' in context)) {
      // Older @fabric/http: no caller connection to route by; Bridges filter on toPeerId.
      if (typeof this.http.broadcast === 'function') this.http.broadcast(msg);
      return { status: 'success' };
    }
    const connections = this._webrtcSignalConnections || new Map();
    if (!context.connection || connections.get(fromPeerId) !== context.connection) {
      return { status: 'error', message: 'fromPeerId is not registered on this connection' };
    }
    const target = connections.get(toPeerId);
    if (!target || target.readyState !== 1) return { status: 'error', message: 'toPeerId is not connected to this Hub' };
    target.send(msg.toBuffer());
    return { status: 'success' };
  }

  _redactBitcoinStatusForNonAdmin (full) {
    if (!full || typeof full !== 'object') return full;
    const out = { ...full };
    delete out.recentTransactions;
    delete out.balance;
    delete out.beacon;
    return out;
  }

  _sanitizeBitcoinStatusForPublic (full) {
    if (!full || typeof full !== 'object') return { available: false, status: 'UNKNOWN', message: 'No status.' };
    const mempoolInfo = full.mempoolInfo && typeof full.mempoolInfo === 'object' ? full.mempoolInfo : null;
    const mempoolTxCount = mempoolInfo && mempoolInfo.size != null ? Number(mempoolInfo.size) : undefined;
    const mempoolBytes = mempoolInfo && mempoolInfo.bytes != null ? Number(mempoolInfo.bytes) : undefined;
    const bestBlockHash = full.bestHash != null && String(full.bestHash).trim()
      ? String(full.bestHash).trim()
      : undefined;
    const heightNorm = this._normBitcoinChainHeight(full.height, full.blockchain);
    const p2pTargets = full.p2pAddNodeTargets;
    return {
      available: !!full.available,
      status: full.status || (full.available ? 'ONLINE' : 'UNAVAILABLE'),
      network: full.network || null,
      ...(heightNorm != null ? { height: heightNorm } : {}),
      ...(bestBlockHash ? { bestBlockHash } : {}),
      message: full.message || undefined,
      ...(mempoolTxCount != null && Number.isFinite(mempoolTxCount) ? { mempoolTxCount } : {}),
      ...(mempoolBytes != null && Number.isFinite(mempoolBytes) ? { mempoolBytes } : {}),
      ...(Array.isArray(p2pTargets) && p2pTargets.length
        ? { p2pAddNodeTargets: p2pTargets.slice(0, 16) }
        : {}),
      ...(full.bitcoinPruned != null ? { bitcoinPruned: !!full.bitcoinPruned } : {}),
      ...(Number.isFinite(full.bitcoinPruneHeight) ? { bitcoinPruneHeight: Math.round(full.bitcoinPruneHeight) } : {})
    };
  }

  /**
   * Positive sats listed on Bitcoin block/tx Fabric documents for inventory HTLC (`purchasePriceSats`).
   * @param {'block'|'transaction'|'rawBlock'} kind
   * @returns {number|undefined}
   */
  _resolveBitcoinDocumentInventoryPriceSats (kind) {
    const b = this.settings && this.settings.bitcoin ? this.settings.bitcoin : {};
    let raw;
    if (kind === 'block') {
      raw = b.documentInventoryBlockPriceSats;
    } else if (kind === 'transaction') {
      raw = b.documentInventoryTransactionPriceSats;
    } else if (kind === 'rawBlock') {
      raw = b.documentInventoryRawBlockPriceSats;
    } else {
      return undefined;
    }
    const n = raw != null && raw !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return Math.round(n);
  }

  /**
   * Unpublish and delete on-disk Bitcoin index documents whose `bitcoinHeight` is below Core `pruneheight`.
   * Local-only: does not append Fabric `Tombstone` (catalogs may diverge; Beacon + P2P `BitcoinBlock` stay aligned).
   */
  async _dropLocalPublishedBitcoinIndexBelowPruneHeight (pruneHeight) {
    const { isDocumentHeightPruned } = require('../functions/bitcoinPruneInventory');
    if (pruneHeight == null || !Number.isFinite(pruneHeight)) return { dropped: 0 };
    this._ensureResourceCollections();
    const coll = this._state.content.collections.documents || {};
    const docs = this._state.documents || {};
    const ids = Object.keys(coll).filter((id) => {
      const c = coll[id];
      const d = docs[id];
      const mime = (d && d.mime) || (c && c.mime) || '';
      if (mime !== FABRIC_BITCOIN_BLOCK_DOC_MIME && mime !== FABRIC_BITCOIN_TX_DOC_MIME && mime !== FABRIC_BITCOIN_RAW_BLOCK_DOC_MIME) return false;
      const h = (d && d.bitcoinHeight != null) ? d.bitcoinHeight : (c && c.bitcoinHeight);
      return isDocumentHeightPruned(pruneHeight, h);
    });
    let dropped = 0;
    for (const id of ids) {
      const unp = this._unpublishDocument(id);
      if (!unp.ok) continue;
      try {
        if (this.fs && typeof this.fs.delete === 'function') this.fs.delete(`documents/${id}.json`);
      } catch (e) {
        console.warn('[HUB:BITCOIN] prune doc file delete:', id, e && e.message ? e.message : e);
      }
      if (this._state.documents[id]) delete this._state.documents[id];
      dropped++;
    }
    if (dropped > 0) {
      this._refreshChainState('bitcoin-prune-inventory');
      this.commit();
      if (typeof this._pushNetworkStatus === 'function') {
        try {
          this._pushNetworkStatus();
        } catch (_) { /* optional */ }
      }
      console.log(
        '[HUB:BITCOIN] dropped', dropped,
        'local Bitcoin block/tx documents below prune height', pruneHeight,
        '(restore via peers / Document Market; chain tips still follow Beacon / P2P)'
      );
    }
    return { dropped };
  }

  async _syncPrunedBitcoinIndexDocuments (status) {
    if (!status || !status.available || !status.blockchain) return;
    const { pruned, pruneHeight } = require('../functions/bitcoinPruneInventory').pruneStatusFromBlockchainInfo(status.blockchain);
    if (!pruned || pruneHeight == null) return;
    await this._dropLocalPublishedBitcoinIndexBelowPruneHeight(pruneHeight);
  }

  async _collectBitcoinStatus (options = {}) {
    const force = !!options.force;
    if (!force && this._bitcoinStatusCache.value && (Date.now() - this._bitcoinStatusCache.updatedAt) < this._bitcoinCacheTTL) {
      return this._bitcoinStatusCache.value;
    }
    return this._coalesceBitcoinStatus();
  }

  /**
   * One status collect at a time. A request made while one runs waits for a
   * single follow-up run, so its answer is never older than the request and
   * any number of callers cost at most two runs.
   * @private
   */
  _coalesceBitcoinStatus () {
    if (this._bitcoinStatusQueued) return this._bitcoinStatusQueued;
    if (!this._bitcoinStatusRunning) {
      this._bitcoinStatusRunning = this._collectBitcoinStatusNow().finally(() => {
        this._bitcoinStatusRunning = null;
      });
      return this._bitcoinStatusRunning;
    }
    this._bitcoinStatusQueued = this._bitcoinStatusRunning.catch(() => {}).then(() => {
      this._bitcoinStatusQueued = null;
      return this._coalesceBitcoinStatus();
    });
    return this._bitcoinStatusQueued;
  }

  /** @private */
  async _collectBitcoinStatusNow () {
    const now = Date.now();
    this._state.content.services = this._state.content.services || {};
    this._state.content.services.bitcoin = this._state.content.services.bitcoin || {};

    const bitcoin = this._getBitcoinService();
    if (!bitcoin) {
      const unavailable = {
        available: false,
        status: 'UNAVAILABLE',
        message: 'Bitcoin service is not configured on this Hub node.',
        balance: 0,
        beacon: { balanceSats: 0, clock: 0 }
      };
      this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic(unavailable);
      this._bitcoinStatusCache = { value: unavailable, updatedAt: now };
      return unavailable;
    }

    const walletName = (bitcoin.walletName || (bitcoin.settings && bitcoin.settings.walletName)) || null;
    const getBalances = walletName && typeof bitcoin._makeWalletRequest === 'function'
      ? () => bitcoin._makeWalletRequest('getbalances', [], walletName).catch(() => bitcoin._makeRPCRequest('getbalances', []).catch(() => null))
      : () => bitcoin._makeRPCRequest('getbalances', []).catch(() => null);

    try {
      const [blockchain, networkInfo, balances, bestHash, height, mempoolInfo] = await Promise.all([
        bitcoin._makeRPCRequest('getblockchaininfo', []),
        bitcoin._makeRPCRequest('getnetworkinfo', []),
        getBalances(),
        bitcoin._makeRPCRequest('getbestblockhash', []),
        bitcoin._makeRPCRequest('getblockcount', []),
        bitcoin._makeRPCRequest('getmempoolinfo', []).catch(() => null)
      ]);

      const heightNorm = this._normBitcoinChainHeight(height, blockchain);
      const chainHeight = heightNorm != null ? heightNorm : 0;

      const maxRecent = 6;
      const recentBlocks = await this._listBitcoinBlockSummaries(bitcoin, {
        fromHeight: Math.max(0, chainHeight - (maxRecent - 1)),
        toHeight: chainHeight
      });
      // Tip-first for status / ListBlocks default (matches prior recentBlocks order).
      recentBlocks.reverse();

      const mempoolSize = mempoolInfo && Number.isFinite(Number(mempoolInfo.size)) ? Number(mempoolInfo.size) : null;
      const mempoolSummaryOnly = mempoolSize != null && mempoolSize > BITCOIN_VERBOSE_MEMPOOL_MAX_TXS;
      const mempoolVerbose = mempoolSummaryOnly
        ? {}
        : await bitcoin._makeRPCRequest('getrawmempool', [true]).catch(() => ({}));
      const mempoolTxs = Object.entries(mempoolVerbose || {})
        .sort((a, b) => Number((b[1] && b[1].time) || 0) - Number((a[1] && a[1].time) || 0))
        .slice(0, 10)
        .map(([txid, tx]) => ({
          txid,
          time: tx && tx.time ? tx.time : null,
          fee: tx && tx.fees ? (tx.fees.base || tx.fees.modified || null) : (tx && tx.fee ? tx.fee : null),
          vsize: tx && tx.vsize != null ? tx.vsize : null
        }));

      const mempoolTxCountFull = mempoolSummaryOnly ? mempoolSize : Object.keys(mempoolVerbose || {}).length;
      const MAX_MEMPOOL_FEE_SUM = 25000;
      let mempoolFeeSats = mempoolSummaryOnly && typeof mempoolInfo.total_fee === 'number'
        ? Math.round(mempoolInfo.total_fee * SATS_PER_BTC)
        : 0;
      let fi = 0;
      for (const txid of Object.keys(mempoolVerbose || {})) {
        if (fi++ >= MAX_MEMPOOL_FEE_SUM) break;
        const tx = mempoolVerbose[txid];
        if (tx && tx.fees) {
          const btc = tx.fees.modified != null ? tx.fees.modified : tx.fees.base;
          if (typeof btc === 'number' && Number.isFinite(btc)) mempoolFeeSats += Math.round(btc * SATS_PER_BTC);
        }
      }
      const mempoolFeesTruncated = !mempoolSummaryOnly && mempoolTxCountFull > MAX_MEMPOOL_FEE_SUM;

      const trusted = balances && balances.mine && balances.mine.trusted != null ? balances.mine.trusted : 0;
      const beacon = this._beaconEpochState || null;
      const { pruned: bitcoinPruned, pruneHeight: bitcoinPruneHeight } = require('../functions/bitcoinPruneInventory').pruneStatusFromBlockchainInfo(blockchain);
      const summary = {
        available: true,
        status: 'ONLINE',
        network: bitcoin.network,
        ...(walletName ? { walletName: String(walletName) } : {}),
        blockchain,
        networkInfo,
        bestHash,
        height: chainHeight,
        mempoolInfo: mempoolInfo || {},
        mempoolTxCount: mempoolTxCountFull,
        mempoolFeeSats,
        mempoolFeesTruncated,
        recentBlocks,
        recentTransactions: mempoolTxs,
        balance: trusted,
        beacon: beacon || undefined,
        p2pAddNodeTargets: this._bitcoinP2pAddNodesList(),
        bitcoinPruned,
        ...(bitcoinPruneHeight != null ? { bitcoinPruneHeight } : {})
      };

      this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic(summary);
      this._bitcoinStatusCache = { value: summary, updatedAt: now };
      return summary;
    } catch (error) {
      const failed = {
        available: false,
        status: 'ERROR',
        message: error && error.message ? error.message : String(error),
        balance: 0,
        beacon: { balanceSats: 0, clock: 0 }
      };
      this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic(failed);
      this._bitcoinStatusCache = { value: failed, updatedAt: now };
      return failed;
    }
  }

  /**
   * Push sanitized Bitcoin status to browsers (wallet-safe fields only).
   */
  _broadcastBitcoinStatusToClients (status) {
    if (!status || !status.available) return;
    try {
      const patch = { op: 'add', path: '/bitcoin', value: this._sanitizeBitcoinStatusForPublic(status) };
      const msg = Message.fromVector(['JSONPatch', JSON.stringify(patch)]);
      if (this._fabricKey) msg.signWithKey(this._fabricKey);
      if (this.http && typeof this.http.broadcast === 'function') {
        this.http.broadcast(msg);
      }
    } catch (err) {
      console.error('[HUB] _broadcastBitcoinStatusToClients error:', err && err.message ? err.message : err);
    }
  }

  /**
   * Gossip the local chain tip to Fabric P2P peers (signed with the agent identity key).
   * Incoming tips are relayed by Fabric `Peer` (Bitcoin block opcode). Use the `BitcoinBlock` vector label so encoders map to the correct opcode (not all cores accept `BITCOIN_BLOCK` as the constructor label).
   * @param {object} payload Same shape as `BitcoinBlock` Fabric message log (tip, height, network, at, …)
   */
  /**
   * Block relay telemetry + compact block relay (`services/blockRelay.js`), created on first use.
   * @returns {BlockRelay}
   */
  _getBlockRelay () {
    if (this.blockRelay) return this.blockRelay;
    const b = (this.settings && this.settings.bitcoin) || {};
    const cfg = (b.blockRelay && typeof b.blockRelay === 'object') ? b.blockRelay : {};
    this.blockRelay = new BlockRelay(Object.assign({ network: b.network, debug: !!this.settings.debug }, cfg), {
      rpc: (method, params) => {
        const svc = this._getBitcoinService();
        if (!svc || typeof svc._makeRPCRequest !== 'function') return Promise.reject(new Error('bitcoin unavailable'));
        return svc._makeRPCRequest(method, params);
      },
      send: (peer, body) => this._sendGenericFabricEnvelopeToPeer(peer, body),
      peers: () => Object.keys((this.agent && this.agent.connections) || {})
    });
    return this.blockRelay;
  }

  _broadcastBitcoinBlockToFabricPeers (payload = {}) {
    try {
      if (!this.agent || typeof this.agent.relayFrom !== 'function') return;
      if (!this.agent.key || !this.agent.key.private) return;
      const tip = String(payload.tip || '').trim();
      if (!tip) return;
      const p2pMsg = Message.fromLegacyBody('BitcoinBlock', payload).signWithKey(this.agent.key);
      this.agent.relayFrom('_hub', p2pMsg);
    } catch (err) {
      console.error('[HUB] _broadcastBitcoinBlockToFabricPeers error:', err && err.message ? err.message : err);
    }
  }

  /**
   * Called when the Bitcoin service receives a new block (ZMQ hashblock).
   * Updates global state, Fabric chain, Activity stream, and broadcasts status to clients.
   */
  /**
   * When a BitcoinBlock arrives over Fabric P2P (e.g. peer resync replay), append to the hub Fabric
   * message log if this tip is not already recorded — keeps two hubs' Fabric views closer without
   * replacing L1 IBD (still use bitcoind addnode / RPC for chain data).
   * @param {object} payload
   * @param {string} [originName] TCP peer host:port
   */
  async _ingestP2pBitcoinBlockForFabricLog (payload = {}, originName) {
    try {
      const tip = String(payload.tip || '').trim();
      if (!tip || !/^[0-9a-fA-F]{64}$/.test(tip)) return;
      const tipHex = tip.toLowerCase();
      if (this._bitcoinBlockTips && this._bitcoinBlockTips.has(tipHex)) return;
      const cached = this._bitcoinStatusCache && this._bitcoinStatusCache.value;
      if (cached && String(cached.bestHash || '').toLowerCase() === tipHex) return;
      const msgs = this._getFabricMessages();
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m && m.type === 'BitcoinBlock' && m.payload && String(m.payload.tip).toLowerCase() === tipHex) {
          this._rememberBitcoinBlockTip(tipHex);
          return;
        }
      }
      const height = payload.height != null ? Number(payload.height) : undefined;
      await this._appendFabricMessage('BitcoinBlock', {
        tip,
        ...(Number.isFinite(height) ? { height } : {}),
        network: payload.network,
        supply: payload.supply,
        at: payload.at || new Date().toISOString(),
        source: 'p2p-gossip',
        ...(originName ? { p2pOrigin: originName } : {})
      });
    } catch (e) {
      console.warn('[HUB] _ingestP2pBitcoinBlockForFabricLog:', e && e.message ? e.message : e);
    }
  }

  async _handleBitcoinBlockUpdate (payload = {}) {
    try {
      this._bitcoinStatusCache = { value: null, updatedAt: 0 };
      const status = await this._collectBitcoinStatus({ force: true });
      if (!status || !status.available) return;

      const tip = String(payload.tip || status.bestHash || '').trim();
      const height = payload.height != null ? Number(payload.height) : Number(status.height);

      const blockPayload = {
        tip: tip || status.bestHash,
        height: Number.isFinite(height) ? height : status.height,
        supply: payload.supply,
        network: status.network,
        at: new Date().toISOString()
      };

      await this._appendFabricMessage('BitcoinBlock', blockPayload);

      if (this.market && this.market.channelsEnabled && typeof this.market.onBitcoinBlock === 'function') {
        try {
          await this.market.onBitcoinBlock({ height: blockPayload.height, tip: blockPayload.tip });
        } catch (marketErr) {
          console.warn('[HUB:MARKET] channel block hook:', marketErr && marketErr.message ? marketErr.message : marketErr);
        }
      }

      this._deliverConfirmedHtlcPayments().catch((deliverErr) => {
        console.warn('[HUB] INVENTORY HTLC block delivery:', deliverErr && deliverErr.message ? deliverErr.message : deliverErr);
      });

      if (this.beacon && this.beacon.state && this.beacon.state.status === 'RUNNING') {
        try {
          await this.beacon.recordEpochFromBlock({
            tip: blockPayload.tip,
            height: blockPayload.height,
            supply: payload.supply
          });
        } catch (beaconErr) {
          console.warn('[HUB:BEACON] recordEpochFromBlock:', beaconErr && beaconErr.message ? beaconErr.message : beaconErr);
        }
      }

      let txCount;
      const rb = Array.isArray(status.recentBlocks) ? status.recentBlocks[0] : null;
      if (rb && (!tip || rb.hash === tip)) txCount = rb.txCount;
      else if (rb) txCount = rb.txCount;

      if (tip && this._lastBitcoinBlockActivityTip !== tip) {
        this._lastBitcoinBlockActivityTip = tip;
        this._broadcastBitcoinBlockToFabricPeers(blockPayload);
        this.recordActivity({
          type: 'Announce',
          object: {
            type: 'BitcoinBlock',
            id: tip,
            name: Number.isFinite(height) ? `Block ${height}` : 'New block',
            height: Number.isFinite(height) ? height : undefined,
            hash: tip,
            txCount,
            supply: payload.supply,
            network: status.network
          }
        });
      }

      this._broadcastBitcoinStatusToClients(status);

      const docBlocksCfg = this.settings.bitcoin && this.settings.bitcoin.documentBlocks;
      const documentBlocksEnabled = !(docBlocksCfg === false || docBlocksCfg === 'false' || docBlocksCfg === 0 || docBlocksCfg === '0');
      const docTxCfg = this.settings.bitcoin && this.settings.bitcoin.documentTransactions;
      const documentTxEnabled = docTxCfg === true || docTxCfg === 'true' || docTxCfg === 1 || docTxCfg === '1';
      const federationScan = this._federationRegistryScanEnabled();
      const initialSync = !!(status.blockchain && status.blockchain.initialblockdownload);
      let fullBlock = null;
      if ((documentBlocksEnabled || federationScan) && tip && !initialSync) {
        try {
          const bitcoinSvc = this._getBitcoinService();
          if (bitcoinSvc && typeof bitcoinSvc._makeRPCRequest === 'function') {
            const verbosity = (documentTxEnabled || federationScan) ? 2 : 1;
            fullBlock = await bitcoinSvc._makeRPCRequest('getblock', [tip, verbosity]);
            if (fullBlock && documentBlocksEnabled) {
              await this._ensureBitcoinBlockPublishedDocument(fullBlock, status.network);
              if (documentTxEnabled) {
                await this._ensureBitcoinTransactionPublishedDocuments(fullBlock, status.network);
              }
            }
          }
        } catch (docErr) {
          console.warn('[HUB:BITCOIN] block document index:', docErr && docErr.message ? docErr.message : docErr);
        }
      }

      try {
        await this._syncPrunedBitcoinIndexDocuments(status);
      } catch (pruneErr) {
        console.warn('[HUB:BITCOIN] prune inventory sync:', pruneErr && pruneErr.message ? pruneErr.message : pruneErr);
      }

      await this._maybeScanSidechainBlock(tip, Number.isFinite(height) ? height : null);
      await this._maybeScanFederationRegistryBlock(tip, Number.isFinite(height) ? height : null, fullBlock);
      await this._maybePublishFabricHallmark(tip, Number.isFinite(height) ? height : null);
    } catch (err) {
      console.error('[HUB] _handleBitcoinBlockUpdate error:', err && err.message ? err.message : err);
    }
  }

  /**
   * Persist a compact Bitcoin block summary as a Fabric Document and publish it to the hub catalog
   * (`collections.documents` + `PublishDocument` message). Idempotent per block (stable JSON → sha256 id).
   * @param {object} block — Bitcoin Core `getblock` verbosity 2 JSON
   * @param {string|null} networkName
   */
  async _ensureBitcoinBlockPublishedDocument (block, networkName) {
    const {
      bitcoinBlockDocumentBuffer,
      bitcoinBlockDocumentId,
      buildBitcoinBlockSummary
    } = require('../functions/bitcoinBlockDocument');
    if (!block || typeof block !== 'object' || !block.hash) return;
    const buffer = bitcoinBlockDocumentBuffer(block, networkName);
    const sizeErr = this._validateDocumentSize(buffer);
    if (sizeErr) {
      console.warn('[HUB:BITCOIN] block document:', sizeErr.message);
      return;
    }
    const id = bitcoinBlockDocumentId(block, networkName);
    const summary = buildBitcoinBlockSummary(block, networkName);
    const h = String(block.hash);
    const name = `Bitcoin block ${summary.height != null && Number.isFinite(Number(summary.height)) ? summary.height : '?'} (${h.slice(0, 10)}…)`;
    const mime = FABRIC_BITCOIN_BLOCK_DOC_MIME;
    const blockPriceSats = this._resolveBitcoinDocumentInventoryPriceSats('block');
    const heightNorm = summary.height != null && Number.isFinite(Number(summary.height)) ? Number(summary.height) : null;
    await this._publishGeneratedDocument({
      id,
      buffer,
      name,
      mime,
      label: 'block document',
      tag: 'bitcoin-block-document',
      catalog: {
        bitcoinBlockHash: h,
        ...(heightNorm != null ? { bitcoinHeight: heightNorm } : {}),
        ...(blockPriceSats != null ? { purchasePriceSats: blockPriceSats } : {})
      },
      activity: { bitcoinBlock: true }
    });
  }

  /**
   * Store a full raw block (consensus serialization) as a published Document
   * other peers can buy (`bitcoin.documentRawBlocks`, off by default: it keeps a
   * second copy of every block beside bitcoind's). The content is split into the
   * normal 32 KiB blobs on delivery. Idempotent per block; follows the prune
   * retention of the other Bitcoin documents via `bitcoinHeight`.
   * @param {{ raw: string, hash: string }} payload `Bitcoin` `rawBlock` event
   * @returns {Promise<boolean>} whether a new document was stored
   */
  async _ensureBitcoinRawBlockDocument (payload = {}) {
    const hash = payload && typeof payload.hash === 'string' ? payload.hash.toLowerCase() : '';
    const rawHex = payload && typeof payload.raw === 'string' ? payload.raw : '';
    if (!/^[0-9a-f]{64}$/.test(hash) || !rawHex || rawHex.length % 2) return false;
    if (!this._rawBlockDocumentHashes) this._rawBlockDocumentHashes = new Set();
    if (this._rawBlockDocumentHashes.has(hash)) return false;
    const buffer = Buffer.from(rawHex, 'hex');
    const sizeErr = this._validateDocumentSize(buffer);
    if (sizeErr) {
      console.warn('[HUB:BITCOIN] raw block document:', sizeErr.message);
      return false;
    }
    const maxBytes = Number(this.settings.bitcoin && this.settings.bitcoin.documentRawBlocksMaxBytes);
    if (Number.isFinite(maxBytes) && maxBytes > 0 && this._rawBlockDocumentBytesTotal() + buffer.length > maxBytes) {
      if (!this._rawBlockDocumentCapWarned) {
        this._rawBlockDocumentCapWarned = true;
        console.warn('[HUB:BITCOIN] raw block documents reached documentRawBlocksMaxBytes', maxBytes, '; not storing more');
      }
      return false;
    }
    let height = null;
    try {
      const header = this.bitcoin && typeof this.bitcoin._makeRPCRequest === 'function'
        ? await this.bitcoin._makeRPCRequest('getblockheader', [hash, true])
        : null;
      if (header && Number.isFinite(Number(header.height))) height = Number(header.height);
    } catch (_) { /* height is optional: without it the document is never pruned */ }
    const id = crypto.createHash('sha256').update(buffer).digest('hex');
    const priceSats = this._resolveBitcoinDocumentInventoryPriceSats('rawBlock');
    this._rawBlockDocumentHashes.add(hash);
    await this._publishGeneratedDocument({
      id,
      buffer,
      name: `Bitcoin raw block ${height != null ? height : '?'} (${hash.slice(0, 10)}…)`,
      mime: FABRIC_BITCOIN_RAW_BLOCK_DOC_MIME,
      label: 'raw block document',
      tag: 'bitcoin-raw-block-document',
      catalog: {
        bitcoinBlockHash: hash,
        ...(height != null ? { bitcoinHeight: height } : {}),
        ...(priceSats != null ? { purchasePriceSats: priceSats } : {})
      },
      activity: { bitcoinRawBlock: true }
    });
    return true;
  }

  /**
   * Bytes of published raw-block documents (for `documentRawBlocksMaxBytes`).
   * @returns {number}
   * @private
   */
  _rawBlockDocumentBytesTotal () {
    const coll = (this._state.content.collections && this._state.content.collections.documents) || {};
    let total = 0;
    for (const row of Object.values(coll)) {
      if (row && row.published && row.mime === FABRIC_BITCOIN_RAW_BLOCK_DOC_MIME) total += Number(row.size) || 0;
    }
    return total;
  }

  /**
   * Persist and publish a document the Hub generated itself (Bitcoin block
   * summaries, raw blocks): write `documents/<id>.json`, add it to the published
   * catalog with `catalog` fields, append `PublishDocument`, record an `Add`.
   * Idempotent: an id already published is left alone.
   * @param {Object} opts
   * @param {string} opts.id Content id (sha256 of `buffer`)
   * @param {Buffer} opts.buffer Document content
   * @param {string} opts.name
   * @param {string} opts.mime
   * @param {string} opts.label Log label
   * @param {string} opts.tag Chain-state refresh tag
   * @param {Object} [opts.catalog] Extra fields on the catalog row (height, price, …)
   * @param {Object} [opts.activity] Extra fields on the `Add` activity object
   * @returns {Promise<void>}
   * @private
   */
  async _publishGeneratedDocument ({ id, buffer, name, mime, label, tag, catalog = {}, activity = {} }) {
    const now = new Date().toISOString();
    this._ensureResourceCollections();
    this._state.documents = this._state.documents || {};
    this._state.content.collections = this._state.content.collections || {};
    this._state.content.collections.documents = this._state.content.collections.documents || {};
    this._state.content.counts = this._state.content.counts || {};

    const coll = this._state.content.collections.documents;
    if (coll[id] && coll[id].published) return;

    const existingRaw = this.fs.readFile(`documents/${id}.json`);
    let parsed;

    if (!existingRaw) {
      // Persist only envelope-whitelisted document fields + content; prune/listing metadata lives on `collections.documents` only.
      const meta = {
        id,
        sha256: id,
        name,
        mime,
        size: buffer.length,
        created: now,
        lineage: id,
        parent: null,
        revision: 1,
        edited: now
      };
      try {
        await this.fs.publish(`documents/${id}.json`, {
          ...meta,
          contentBase64: buffer.toString('base64')
        });
      } catch (e) {
        console.error(`[HUB:BITCOIN] ${label} persist failed:`, e && e.message ? e.message : e);
        return;
      }
      this._state.documents[id] = { ...meta };
      this._refreshChainState(tag);
      // Single activity: `Add` to the documents collection below (avoids paired Create+Add rows).
      parsed = meta;
    } else {
      try {
        parsed = JSON.parse(existingRaw);
      } catch (e) {
        console.error(`[HUB:BITCOIN] ${label} corrupt:`, id, e && e.message ? e.message : e);
        return;
      }
      if (!this._state.documents[id]) {
        this._state.documents[id] = {
          id: parsed.id || id,
          sha256: parsed.sha256 || id,
          name: parsed.name || name,
          mime: parsed.mime || mime,
          size: parsed.size != null ? parsed.size : buffer.length,
          created: parsed.created || now,
          lineage: parsed.lineage || id,
          parent: parsed.parent || null,
          revision: parsed.revision || 1,
          edited: parsed.edited || now
        };
      }
    }

    if (coll[id] && coll[id].published) return;

    const pubNow = new Date().toISOString();
    const exists = !!coll[id];
    coll[id] = {
      id,
      document: id,
      name: parsed.name || name,
      mime: parsed.mime || mime,
      size: parsed.size != null ? parsed.size : buffer.length,
      sha256: parsed.sha256 || id,
      created: parsed.created || pubNow,
      lineage: parsed.lineage || id,
      parent: parsed.parent != null ? parsed.parent : null,
      revision: parsed.revision || 1,
      edited: parsed.edited || parsed.created || pubNow,
      published: pubNow,
      ...catalog
    };
    if (!exists) {
      this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
    }

    try {
      await this._appendFabricMessage('PublishDocument', {
        id,
        name: coll[id].name,
        mime: coll[id].mime
      });
    } catch (e) {
      console.error('[HUB:BITCOIN] PublishDocument message failed:', e && e.message ? e.message : e);
    }
    this._refreshChainState(`publish-${tag}`);
    this.commit();
    if (typeof this._pushNetworkStatus === 'function') {
      try {
        this._pushNetworkStatus();
      } catch (_) { /* optional */ }
    }
    try {
      this.recordActivity({
        type: 'Add',
        object: {
          type: 'Document',
          id,
          name: coll[id].name,
          mime: coll[id].mime,
          size: coll[id].size,
          sha256: coll[id].sha256,
          published: pubNow,
          ...activity
        },
        target: { type: 'Collection', name: 'documents' }
      });
    } catch (_) { /* optional */ }
  }

  /**
   * Publish verbose transactions from a `getblock` … 2 result as Fabric documents (optional; see `documentTransactions`).
   * @param {object} block
   * @param {string|null} networkName
   */
  async _ensureBitcoinTransactionPublishedDocuments (block, networkName) {
    const {
      bitcoinTransactionDocumentBuffer,
      bitcoinTransactionDocumentId
    } = require('../functions/bitcoinTransactionDocument');
    if (!block || typeof block !== 'object' || !block.hash) return;
    const txs = Array.isArray(block.tx) ? block.tx : [];
    if (txs.length === 0) return;
    if (txs.length > BITCOIN_TX_DOC_INDEX_MAX_TXS) {
      if (this.settings.debug) {
        console.debug('[HUB:BITCOIN] skip tx document index: too many txs in block', txs.length);
      }
      return;
    }
    const bh = String(block.hash);
    const bheight = block.height != null && Number.isFinite(Number(block.height)) ? Number(block.height) : null;
    const txPriceSats = this._resolveBitcoinDocumentInventoryPriceSats('transaction');

    for (const tx of txs) {
      if (!tx || typeof tx !== 'object') continue;
      const buffer = bitcoinTransactionDocumentBuffer(tx, bh, bheight, networkName);
      if (!buffer) {
        if (this.settings.debug) {
          const tid = tx.txid != null ? String(tx.txid).slice(0, 16) : '';
          console.debug('[HUB:BITCOIN] tx document skip (no canonical hex):', tid);
        }
        continue;
      }
      const sizeErr = this._validateDocumentSize(buffer);
      if (sizeErr) {
        console.warn('[HUB:BITCOIN] tx document:', sizeErr.message);
        continue;
      }
      const id = bitcoinTransactionDocumentId(tx, bh, bheight, networkName);
      if (!id) continue;
      const txid = tx.txid != null ? String(tx.txid) : '';
      const shortTx = txid ? txid.slice(0, 10) : '?';
      const name = `Bitcoin tx ${shortTx}… (block ${bheight != null ? bheight : '?'})`;
      const mime = FABRIC_BITCOIN_TX_DOC_MIME;
      const now = new Date().toISOString();

      this._ensureResourceCollections();
      this._state.documents = this._state.documents || {};
      this._state.content.collections.documents = this._state.content.collections.documents || {};
      const coll = this._state.content.collections.documents;

      if (coll[id] && coll[id].published) continue;

      const existingRaw = this.fs.readFile(`documents/${id}.json`);
      let parsed;
      if (!existingRaw) {
        const meta = {
          id,
          sha256: id,
          name,
          mime,
          size: buffer.length,
          created: now,
          lineage: id,
          parent: null,
          revision: 1,
          edited: now
        };
        try {
          await this.fs.publish(`documents/${id}.json`, {
            ...meta,
            contentBase64: buffer.toString('base64')
          });
        } catch (e) {
          console.error('[HUB:BITCOIN] tx document persist failed:', e && e.message ? e.message : e);
          continue;
        }
        this._state.documents[id] = { ...meta };
        this._refreshChainState('bitcoin-tx-document');
        parsed = meta;
      } else {
        try {
          parsed = JSON.parse(existingRaw);
        } catch (e) {
          console.error('[HUB:BITCOIN] tx document corrupt:', id, e && e.message ? e.message : e);
          continue;
        }
        if (!this._state.documents[id]) {
          this._state.documents[id] = {
            id: parsed.id || id,
            sha256: parsed.sha256 || id,
            name: parsed.name || name,
            mime: parsed.mime || mime,
            size: parsed.size != null ? parsed.size : buffer.length,
            created: parsed.created || now,
            lineage: parsed.lineage || id,
            parent: parsed.parent || null,
            revision: parsed.revision || 1,
            edited: parsed.edited || now
          };
        }
      }

      if (coll[id] && coll[id].published) continue;

      const pubNow = new Date().toISOString();
      const exists = !!coll[id];
      coll[id] = {
        id,
        document: id,
        name: parsed.name || name,
        mime: parsed.mime || mime,
        size: parsed.size != null ? parsed.size : buffer.length,
        sha256: parsed.sha256 || id,
        created: parsed.created || pubNow,
        lineage: parsed.lineage || id,
        parent: parsed.parent != null ? parsed.parent : null,
        revision: parsed.revision || 1,
        edited: parsed.edited || parsed.created || pubNow,
        published: pubNow,
        bitcoinBlockHash: bh,
        ...(bheight != null ? { bitcoinHeight: bheight } : {}),
        ...(txid ? { bitcoinTxid: txid } : {}),
        ...(txPriceSats != null ? { purchasePriceSats: txPriceSats } : {})
      };
      if (!exists) {
        this._state.content.counts = this._state.content.counts || {};
        this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
      }

      try {
        await this._appendFabricMessage('PublishDocument', {
          id,
          name: coll[id].name,
          mime: coll[id].mime
        });
      } catch (e) {
        console.error('[HUB:BITCOIN] tx PublishDocument message failed:', e && e.message ? e.message : e);
      }
      this._refreshChainState('publish-bitcoin-tx-document');
      this.commit();
    }
  }

  /**
   * Optional playnet / sidechain indexing: scan new block for OP_RETURN markers and watched addresses.
   * Enable with `settings.bitcoin.sidechainScan.enable` (off by default for production).
   * When `settings.bitcoin.hallmarks.scan` is on, also decode Fabric hallmark OP_RETURNs.
   */
  async _maybeScanSidechainBlock (blockHash, height) {
    const cfg = this.settings.bitcoin && this.settings.bitcoin.sidechainScan;
    const hm = this.settings.bitcoin && this.settings.bitcoin.hallmarks;
    const hallmarksScan = !!(hm && hm.scan);
    if ((!cfg || !cfg.enable) && !hallmarksScan) return;
    if (!blockHash) return;
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') return;
    try {
      const { scanBlockForSidechainSignals } = require('../functions/sidechainBlockScan');
      const scanCfg = Object.assign({}, cfg || {}, {
        hallmarksScan,
        tipBlockHashHex: blockHash
      });
      if (!cfg || !cfg.enable) {
        // Hallmark-only scan: disable fab100 magic matching noise.
        scanCfg.opReturnMagicHex = '';
        scanCfg.watchAddresses = [];
        scanCfg.recordTimelocks = false;
      }
      const summary = await scanBlockForSidechainSignals(bitcoin, blockHash, height != null ? height : -1, scanCfg);
      if (!summary || !Array.isArray(summary.signals) || summary.signals.length === 0) return;
      if (this.settings.debug) {
        console.log('[HUB:SIDECHAIN]', `block ${summary.height}`, summary.signals.length, 'signal(s)');
      }
      const hallmarks = summary.signals.filter((s) => s && s.kind === 'fabric_hallmark');
      for (const h of hallmarks) {
        try {
          this.recordActivity({
            type: 'FabricHallmark',
            object: {
              txid: h.txid,
              vout: h.vout,
              tipHashSuffixHex: h.tipHashSuffixHex,
              commitmentHex: h.commitmentHex,
              tipMatch: h.tipMatch,
              blockHash: summary.blockHash,
              height: summary.height
            }
          });
        } catch (_) { /* optional */ }
      }
      try {
        this.recordActivity({
          type: 'SidechainScan',
          object: {
            blockHash: summary.blockHash,
            height: summary.height,
            count: summary.signals.length,
            hallmarkCount: hallmarks.length
          }
        });
      } catch (_) { /* recordActivity optional */ }
    } catch (e) {
      console.warn('[HUB:SIDECHAIN] scan failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * Opt-in OP_RETURN hallmark publish (regtest). On-chain only — no P2P relay.
   * @param {string} tipBlockHash
   * @param {number|null} height
   */
  async _maybePublishFabricHallmark (tipBlockHash, height) {
    const hm = this.settings.bitcoin && this.settings.bitcoin.hallmarks;
    if (!hm || !hm.enable || !tipBlockHash) return;
    const tip = String(tipBlockHash).replace(/\s+/g, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(tip)) return;
    if (this._lastFabricHallmarkTip === tip) return;

    const bitcoin = this._getBitcoinService();
    if (!bitcoin || bitcoin.network !== 'regtest') return;
    const contractId = this.contract && this.contract.id != null ? String(this.contract.id) : '';
    if (!contractId) {
      console.warn('[HUB:HALLMARK] skip: Hub contract id unavailable');
      return;
    }

    try {
      const sidechain = this._getSidechainSnapshotForBeacon();
      const contracts = this._getContractsSnapshotForBeacon();
      const result = await publishFabricHallmarkFromState(bitcoin, {
        tipBlockHashHex: tip,
        contractId,
        sidechain,
        contracts
      });
      this._lastFabricHallmarkTip = tip;
      console.log('[HUB:HALLMARK]', `published tip=${tip.slice(0, 12)}… txid=${result.txid}`);
      try {
        this.recordActivity({
          type: 'FabricHallmark',
          object: {
            tipBlockHash: tip,
            height: height != null ? height : undefined,
            commitmentHex: result.commitmentHex,
            tipHashSuffixHex: result.tipHashSuffixHex,
            contractIdHex: result.contractIdHex,
            sidechain,
            contracts: contracts
              ? {
                clock: contracts.clock,
                stateDigest: contracts.stateDigest
              }
              : null,
            txid: result.txid,
            published: true
          }
        });
      } catch (_) { /* optional */ }
      await this._collectBitcoinStatus({ force: true }).catch(() => {});
    } catch (err) {
      console.warn('[HUB:HALLMARK] publish failed:', err && err.message ? err.message : err);
    }
  }

  /**
   * Derive + publish a hallmark for the current tip (admin RPC helper).
   * @param {object} req
   * @returns {Promise<object>}
   */
  async _publishFabricHallmarkRpc (req = {}) {
    const token = String(req.adminToken || req.token || '').trim();
    if (!this.setup || !this.setup.verifyAdminToken(token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) {
      return { status: 'error', message: 'Bitcoin service unavailable' };
    }
    if (bitcoin.network !== 'regtest') {
      return { status: 'error', message: 'Fabric hallmark publish is only supported on regtest' };
    }
    let tip = String(req.tipBlockHash || req.tip || '').replace(/\s+/g, '').toLowerCase();
    if (!tip) {
      try {
        tip = String(await bitcoin._makeRPCRequest('getbestblockhash', []) || '').toLowerCase();
      } catch (e) {
        return { status: 'error', message: e && e.message ? e.message : 'could not read tip' };
      }
    }
    if (!/^[0-9a-f]{64}$/.test(tip)) {
      return { status: 'error', message: 'tipBlockHash must be 64 hex characters' };
    }
    const contractId = this.contract && this.contract.id != null ? String(this.contract.id) : '';
    if (!contractId) {
      return { status: 'error', message: 'Hub contract id unavailable' };
    }
    try {
      const sidechain = this._getSidechainSnapshotForBeacon();
      const contracts = this._getContractsSnapshotForBeacon();
      const result = await publishFabricHallmarkFromState(bitcoin, {
        tipBlockHashHex: tip,
        contractId,
        sidechain,
        contracts
      });
      this._lastFabricHallmarkTip = tip;
      try {
        this.recordActivity({
          type: 'FabricHallmark',
          object: {
            tipBlockHash: tip,
            commitmentHex: result.commitmentHex,
            tipHashSuffixHex: result.tipHashSuffixHex,
            contractIdHex: result.contractIdHex,
            sidechain,
            contracts: contracts
              ? { clock: contracts.clock, stateDigest: contracts.stateDigest }
              : null,
            txid: result.txid,
            published: true,
            via: 'PublishFabricHallmark'
          }
        });
      } catch (_) { /* optional */ }
      await this._collectBitcoinStatus({ force: true }).catch(() => {});
      return {
        type: 'PublishFabricHallmarkResult',
        tipBlockHash: tip,
        commitmentHex: result.commitmentHex,
        tipHashSuffixHex: result.tipHashSuffixHex,
        contractIdHex: result.contractIdHex || normalizeContractIdHex(contractId),
        payloadHex: result.payloadHex,
        txid: result.txid,
        txHex: result.hex
      };
    } catch (err) {
      return {
        status: 'error',
        message: err && err.message ? err.message : String(err)
      };
    }
  }

  /**
   * Wallet / mempool refresh on transaction-related ZMQ (no new chain tip).
   * bitcoind announces every mempool admission, so the refresh trails them:
   * at most one per `bitcoin.transactionStatusMs` (default 5 s).
   * @returns {Promise<void>|undefined} The scheduled refresh, or nothing when one is already due.
   */
  _handleBitcoinTransactionUpdate (_payload = {}) {
    if (this._bitcoinTxStatusTimer) return undefined;
    const configured = Number(this.settings.bitcoin && this.settings.bitcoin.transactionStatusMs);
    const windowMs = Number.isFinite(configured) && configured >= 0 ? configured : 5000;
    const wait = Math.max(0, windowMs - (Date.now() - (this._bitcoinTxStatusAt || 0)));
    return new Promise((resolve) => {
      this._bitcoinTxStatusTimer = setTimeout(async () => {
        this._bitcoinTxStatusTimer = null;
        this._bitcoinTxStatusAt = Date.now();
        try {
          const status = await this._collectBitcoinStatus({ force: true });
          if (status && status.available) this._broadcastBitcoinStatusToClients(status);
        } catch (err) {
          console.error('[HUB] _handleBitcoinTransactionUpdate error:', err && err.message ? err.message : err);
        }
        resolve();
      }, wait);
      if (typeof this._bitcoinTxStatusTimer.unref === 'function') this._bitcoinTxStatusTimer.unref();
    });
  }

  _handleBitcoinStatusRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const status = await this._collectBitcoinStatus({ force: true });
      const token = this._extractOptionalAdminTokenFromRequest(req);
      const isAdmin = this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(token);
      // Always 200 so the client receives balance/beacon/message even when unavailable
      let body = status && typeof status === 'object'
        ? { ...status, balance: status.balance != null ? status.balance : 0, beacon: status.beacon || { balanceSats: 0, clock: 0 } }
        : { available: false, status: 'UNAVAILABLE', balance: 0, beacon: { balanceSats: 0, clock: 0 }, message: 'Bitcoin status unknown.' };
      if (!isAdmin && body && typeof body === 'object') {
        body = this._redactBitcoinStatusForNonAdmin(body);
      }
      return res.status(200).json(body);
    });
  }

  _handleHubUiConfigRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const { normalizeHubUiAlerts } = require('../functions/hubUiAlerts');
      const raw = this.settings.ui && Array.isArray(this.settings.ui.alerts)
        ? this.settings.ui.alerts
        : [];
      const alerts = normalizeHubUiAlerts(raw);
      return res.status(200).json({ success: true, alerts });
    });
  }

  _pathUnderHubStoreRoot (absPath) {
    const root = path.resolve(hubStoreRoot());
    const abs = path.resolve(absPath);
    return abs === root || abs.startsWith(root + path.sep);
  }

  /**
   * Absolute paths removed by self-destruct (each must stay under the Hub writable root).
   * @returns {string[]}
   */
  _collectSelfDestructRemovalTargets () {
    const root = path.resolve(hubStoreRoot());
    const out = [];
    const storesDir = path.join(root, 'stores');
    if (this._pathUnderHubStoreRoot(storesDir)) out.push(storesDir);
    const logsDir = path.join(root, 'logs');
    if (this._pathUnderHubStoreRoot(logsDir)) out.push(logsDir);
    return out;
  }

  /**
   * @param {http.ServerResponse} res
   */
  _scheduleHubSelfDestructWipe (res) {
    const hub = this;
    let ran = false;
    const run = async () => {
      if (ran) return;
      ran = true;
      console.error('[HUB] SELF-DESTRUCT: stopping services, then removing local stores/logs…');
      try {
        await hub.stop();
      } catch (err) {
        console.warn('[HUB] Self-destruct: stop() error (continuing with disk wipe):', err && err.message ? err.message : err);
      }
      const targets = hub._collectSelfDestructRemovalTargets();
      const wiped = [];
      const errors = [];
      for (const p of targets) {
        try {
          await fs.promises.rm(p, { recursive: true, force: true });
          wiped.push(p);
        } catch (e) {
          errors.push({ path: p, message: e && e.message ? e.message : String(e) });
        }
      }
      if (errors.length) {
        console.error('[HUB] SELF-DESTRUCT: disk errors:', errors);
      } else {
        console.error('[HUB] SELF-DESTRUCT: removed', wiped.length, 'path(s). Exiting process.');
      }
      if (process.env.NODE_ENV === 'test' && process.env.FABRIC_HUB_SELF_DESTRUCT_EXIT !== '1') {
        return;
      }
      process.exit(errors.length ? 1 : 0);
    };
    res.once('finish', () => setImmediate(run));
    setTimeout(() => {
      if (!ran) {
        console.warn('[HUB] SELF-DESTRUCT: response finish not seen; running wipe anyway.');
        setImmediate(run);
      }
    }, 5000);
  }

  _handleSettingsSelfDestructRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const token = SetupService.extractBearerToken(req);
      if (!this.setup.verifyAdminToken(token)) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Admin token required' });
      }
      const body = req.body || {};
      const phrase = typeof body.confirmPhrase === 'string' ? body.confirmPhrase.trim() : '';
      if (phrase !== HUB_SELF_DESTRUCT_CONFIRM_PHRASE) {
        return res.status(400).json({
          error: 'Bad Request',
          message: `confirmPhrase must be exactly: ${HUB_SELF_DESTRUCT_CONFIRM_PHRASE}`
        });
      }
      this._scheduleHubSelfDestructWipe(res);
      return res.status(200).json({
        ok: true,
        message: 'Local Hub data wipe started. This process will exit; restart the Hub to run first-time setup again.',
        confirmPhraseRequired: HUB_SELF_DESTRUCT_CONFIRM_PHRASE,
        willRemove: this._collectSelfDestructRemovalTargets()
      });
    });
  }

  _handleSettingsListRequest (req, res) {
    // Same Accept negotiation as `GET /settings/:name`: HTML shell for `Accept: text/html` (SPA
    // refresh on `/settings`); JSON for `Accept: application/json`. The app must not rely on
    // default `*/*` for the setup probe—`HubInterface` and tests use `Accept: application/json`.
    return this.http.jsonOrShell(req, res, async () => {
      const isAdmin = this._isSetupAdminRequest(req);
      const settings = this.setup.redactSettingsForHttp(this.setup.listSettings(), isAdmin);
      const setupStatus = this.setup.getSetupStatus();
      const hubSetupSecret = getHubSetupUiSecretTrimmed();
      const requiresSetupUiSecret = !!(setupStatus.needsSetup && hubSetupSecret.length > 0);
      return res.status(200).json({ success: true, settings, ...setupStatus, requiresSetupUiSecret });
    });
  }

  _handleSettingsVerifySetupUiRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const hubSetupSecret = getHubSetupUiSecretTrimmed();
      if (!hubSetupSecret.length) {
        return res.status(400).json({ error: 'Bad Request', message: 'FABRIC_HUB_SETUP_UI_SECRET is not set.' });
      }
      const setupStatus = this.setup.getSetupStatus();
      const body = req.body || {};
      const provided = body.setupUiSecret || body.SETUP_UI_SECRET || '';
      if (!(setupStatus.needsSetup && !setupStatus.configured)) {
        return res.status(200).json({ success: true, skipped: true });
      }
      if (!timingSafeSha256Utf8Match(provided, hubSetupSecret)) {
        return res.status(403).json({ error: 'Forbidden', message: 'Invalid setup UI secret.' });
      }
      return res.status(200).json({ success: true });
    });
  }

  _mergeSetupSettingsIntoStateContent () {
    if (!this._state) return;
    this._state.content = this._state.content || {};
    if (!this.setup || typeof this.setup.listSettings !== 'function') return;
    const fromSetup = this.setup.listSettings();
    if (!fromSetup || typeof fromSetup !== 'object' || !Object.keys(fromSetup).length) return;
    this._state.content.settings = Object.assign({}, this._state.content.settings || {}, fromSetup);
  }

  /**
   * Persist first-time setup onto runtime Bitcoin settings and Hub STATE so the
   * next process boot (and this process's commit()) keep IS_CONFIGURED.
   * @param {Object} initialConfig
   * @returns {{ ok: boolean, configured: boolean, peersDir: string|null, settingsPath: string|null }}
   */
  _applyFirstTimeSetupStores (initialConfig = {}) {
    applyHubBitcoinRuntimeFromSetup(this.settings, initialConfig);
    if (this.bitcoin && this.bitcoin.settings) {
      applyHubBitcoinRuntimeFromSetup({ bitcoin: this.bitcoin.settings, lightning: this.settings.lightning }, initialConfig);
    }
    const seeded = seedHubStoresAfterSetup(this);
    if (initialConfig.TOR_ENABLE !== undefined) {
      this.settings.tor = applyTorSetup(this.settings, initialConfig, process.env);
      this._restartTor().catch((err) => {
        console.warn('[HUB:TOR] Start after setup failed:', err && err.message ? err.message : err);
      });
    }
    if (initialConfig.HTTP_SHARED_MODE === true) {
      if (!this._httpRebindLock) this._httpRebindLock = Promise.resolve();
      this._httpRebindLock = this._httpRebindLock
        .then(() => this._rebindHttpForSharedModeIfChanged())
        .catch((err) => {
          console.warn('[HUB] HTTP_SHARED_MODE apply after setup failed:', err && err.message ? err.message : err);
        });
    }
    return seeded;
  }

  /**
   * Federation member URLs come from invites. A Hub with a public origin never
   * posts to loopback or private-network hosts; a local or LAN Hub may.
   * @returns {boolean}
   */
  _federationPrivateDeliveryAllowed () {
    const origin = (this.settings.payjoin && this.settings.payjoin.publicOrigin) || '';
    if (!origin) return true;
    try {
      return isPrivateHost(new URL(origin).hostname);
    } catch (_) {
      return false;
    }
  }

  _handleSettingsBootstrapRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const status = this.setup.getSetupStatus();
      if (status.configured) {
        return res.status(403).json({ error: 'Already configured', message: 'Hub is already configured.' });
      }
      const body = req.body || {};
      const refusal = this._firstRunSetupRequestError(req);
      if (refusal) return res.status(403).json({ error: 'Forbidden', message: refusal });
      const initialConfig = buildHubSetupInitialConfig(body);
      const result = await this.setup.createAdminToken(initialConfig);
      const stores = this._applyFirstTimeSetupStores(initialConfig);
      setImmediate(() => {
        this._startManagedChainsAfterSetup(initialConfig).catch((err) => {
          console.warn(
            '[HUB] Post-setup Bitcoin/Lightning start failed:',
            err && err.message ? err.message : err
          );
        });
      });
      return res.status(200).json(Object.assign({}, result, { stores }));
    });
  }

  /**
   * Why a first-run setup call (admin token mint, binary install) is refused,
   * or null. Before setup, whoever reaches `POST /settings` gets the admin
   * token, and CORS is `*`: a page on another site could mint it through
   * 127.0.0.1. So a browser call must come from this Hub's own page, and
   * without the setup secret only a loopback caller qualifies.
   * @param {Object} req Express request
   * @returns {string|null}
   */
  _firstRunSetupRequestError (req) {
    if (isCrossOriginRead(req)) return 'Set up this Hub from its own page.';
    const hubSetupSecret = getHubSetupUiSecretTrimmed();
    if (hubSetupSecret.length) {
      const body = req.body || {};
      const provided = body.setupUiSecret || body.SETUP_UI_SECRET || '';
      return timingSafeSha256Utf8Match(provided, hubSetupSecret) ? null : 'Invalid setup UI secret.';
    }
    if (!isTrustedLoopbackRequest(req, { allowedHosts: this._loopbackAllowedHosts || [] })) {
      return 'Set FABRIC_HUB_SETUP_UI_SECRET to set up this Hub from another machine.';
    }
    return null;
  }

  _authorizeManagedBinariesWrite (req, res) {
    const status = this.setup && typeof this.setup.getSetupStatus === 'function'
      ? this.setup.getSetupStatus()
      : { configured: true, needsSetup: false };
    if (status.needsSetup && !status.configured) {
      const refusal = this._firstRunSetupRequestError(req);
      if (refusal) {
        res.status(403).json({ error: 'Forbidden', message: refusal });
        return false;
      }
      return true;
    }
    if (!this._isSetupAdminRequest(req)) {
      res.status(403).json({ error: 'Forbidden', message: 'Admin token required to install node binaries.' });
      return false;
    }
    return true;
  }

  _handleManagedBinariesGetRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const status = getManagedBinariesStatus();
      return res.status(200).json({
        success: true,
        ...status,
        job: this._managedBinariesJob || null,
        lastCheck: this._managedBinariesLastCheck || null
      });
    });
  }

  _handleManagedBinariesInstallRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      if (!this._authorizeManagedBinariesWrite(req, res)) return;
      if (this._managedBinariesJob && this._managedBinariesJob.running) {
        return res.status(409).json({
          error: 'Install in progress',
          job: this._managedBinariesJob
        });
      }
      const body = req.body || {};
      const wantBitcoin = body.bitcoin !== false;
      const wantLightning = body.lightning === true;
      this._managedBinariesJob = {
        kind: 'install',
        running: true,
        error: null,
        result: null,
        progress: { phase: 'starting' },
        startedAt: new Date().toISOString()
      };
      try {
        const result = await installManagedBinaries({
          bitcoin: wantBitcoin,
          lightning: wantLightning,
          onProgress: (ev) => {
            this._managedBinariesJob.progress = ev || {};
          }
        });
        this._managedBinariesJob.running = false;
        this._managedBinariesJob.result = result;
        this._managedBinariesJob.finishedAt = new Date().toISOString();
        applyManagedNodeBinariesToProcessEnv();
        const configured = this.setup && this.setup.getSetupStatus && this.setup.getSetupStatus().configured;
        if (configured || this._bitcoinDeferred) {
          setImmediate(() => {
            this._startManagedChainsAfterSetup({
              BITCOIN_MANAGED: wantBitcoin,
              LIGHTNING_MANAGED: wantLightning
            }).catch((err) => {
              console.warn(
                '[HUB] Bitcoin/Lightning start after binary install failed:',
                err && err.message ? err.message : err
              );
            });
          });
        }
        return res.status(200).json({ success: true, ...result, job: this._managedBinariesJob });
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        this._managedBinariesJob.running = false;
        this._managedBinariesJob.error = message;
        this._managedBinariesJob.finishedAt = new Date().toISOString();
        return res.status(500).json({ error: 'Install failed', message, job: this._managedBinariesJob });
      }
    });
  }

  _handleManagedBinariesCheckRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      if (!this._authorizeManagedBinariesWrite(req, res)) return;
      if (this._managedBinariesJob && this._managedBinariesJob.running) {
        return res.status(409).json({
          error: 'Binaries job in progress',
          job: this._managedBinariesJob
        });
      }
      const body = req.body || {};
      const wantBitcoin = body.bitcoin !== false;
      const wantLightning = body.lightning === true;
      this._managedBinariesJob = {
        kind: 'check',
        running: true,
        error: null,
        result: null,
        progress: { phase: 'starting', message: 'Checking publishers…' },
        startedAt: new Date().toISOString()
      };
      try {
        const result = await checkManagedBinariesRemote({
          bitcoin: wantBitcoin,
          lightning: wantLightning,
          onProgress: (ev) => {
            this._managedBinariesJob.progress = ev || {};
          }
        });
        this._managedBinariesJob.running = false;
        this._managedBinariesJob.result = result;
        this._managedBinariesJob.finishedAt = new Date().toISOString();
        this._managedBinariesLastCheck = result;
        applyManagedNodeBinariesToProcessEnv();
        return res.status(200).json({
          success: true,
          ...result,
          job: this._managedBinariesJob,
          lastCheck: result
        });
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        this._managedBinariesJob.running = false;
        this._managedBinariesJob.error = message;
        this._managedBinariesJob.finishedAt = new Date().toISOString();
        return res.status(500).json({ error: 'Check failed', message, job: this._managedBinariesJob });
      }
    });
  }

  /**
   * After first-time setup or a binaries install, start deferred managed bitcoind / lightningd.
   * @param {object} [initialConfig]
   * @returns {Promise<void>}
   */
  async _startManagedChainsAfterSetup (initialConfig = {}) {
    applyManagedNodeBinariesToProcessEnv();
    const bitcoinManaged = !isExplicitFalse(initialConfig.BITCOIN_MANAGED) && !isExplicitFalse(initialConfig.bitcoinManaged);
    const lightningManaged = !isExplicitFalse(initialConfig.LIGHTNING_MANAGED) && !isExplicitFalse(initialConfig.lightningManaged);
    applyHubBitcoinRuntimeFromSetup(this.settings, initialConfig);
    if (this.bitcoin && this.bitcoin.settings) {
      applyHubBitcoinRuntimeFromSetup({ bitcoin: this.bitcoin.settings, lightning: this.settings.lightning }, initialConfig);
    }
    if (this.settings.bitcoin) this.settings.bitcoin.managed = bitcoinManaged;
    if (!this.settings.lightning) this.settings.lightning = {};
    this.settings.lightning.managed = lightningManaged;

    if (!this.bitcoin || !bitcoinManaged) return;
    if (!bitcoindAvailable()) {
      console.warn('[HUB] Post-setup Bitcoin start skipped: bitcoind still missing.');
      return;
    }

    const publicStatus = this._state.content.services && this._state.content.services.bitcoin
      && this._state.content.services.bitcoin.status;
    const alreadyUp = !!(this.bitcoin._nodeProcess || (publicStatus && publicStatus.available === true));
    if (alreadyUp) {
      if (lightningManaged) await this._startLightningServiceIfEnabled();
      return;
    }

    this._bitcoinDeferred = false;
    const result = await this._startBitcoinServiceWithTimeout();
    if (result && result.started) {
      console.log('[HUB] Bitcoin service ready (post-setup).');
      await this.startBeacon();
      if (lightningManaged) await this._startLightningServiceIfEnabled();
    } else {
      const msg = result && result.reason ? result.reason : 'Bitcoin failed to start after binary install.';
      console.warn('[HUB]', msg);
    }
  }

  _handleSettingsGetRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const name = req.params && req.params.name;
      if (!name) return res.status(400).json({ error: 'Setting name is required' });
      const raw = this.setup.getSetting(name);
      if (raw === undefined) return res.status(404).json({ error: 'Setting not found', setting: name });
      const value = this.setup.redactSettingValue(name, raw, this._isSetupAdminRequest(req));
      return res.status(200).json({ success: true, setting: name, value });
    });
  }

  _handleSettingsPutRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const token = SetupService.extractBearerToken(req);
      if (!this.setup.verifyAdminToken(token)) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Admin token required' });
      }
      const name = req.params && req.params.name;
      if (!name) return res.status(400).json({ error: 'Setting name is required' });
      const body = req.body || {};
      const value = body.value !== undefined ? body.value : body;
      if (value === undefined || value === null) return res.status(400).json({ error: 'Setting value is required' });
      const settingName = String(name).trim();
      if (settingName === hubNetworkJoin.SETTING_ADDNODES || settingName === hubNetworkJoin.SETTING_PEERS) {
        let list;
        try {
          list = hubNetworkJoin.parseHostPortList(value);
        } catch (err) {
          return res.status(400).json({ error: 'Invalid value', message: err.message });
        }
        const previous = this._networkJoinSettings();
        await this.setup.setSetting(settingName, list);
        const applied = await this._applyNetworkJoinLive(settingName === hubNetworkJoin.SETTING_ADDNODES
          ? { addnodes: list }
          : { peers: list });
        if (settingName === hubNetworkJoin.SETTING_ADDNODES) {
          const bitcoin = this._getBitcoinService();
          const removed = previous.addnodes.filter((n) => !list.includes(n));
          if (this.settings.bitcoin && Array.isArray(this.settings.bitcoin.p2pAddNodes)) {
            this.settings.bitcoin.p2pAddNodes = this.settings.bitcoin.p2pAddNodes.filter((n) => !removed.includes(n));
          }
          for (const node of removed) {
            try {
              if (bitcoin) await bitcoin._makeRPCRequest('addnode', [node, 'remove']);
            } catch (_) { /* not in bitcoind's list */ }
          }
        }
        return res.status(200).json({ success: true, setting: name, value: list, applied });
      }
      await this.setup.setSetting(name, value);

      if (settingName.startsWith('TOR_')) {
        this.settings.tor = applyTorSetup(this.settings, this.setup.listSettings(), process.env);
        await this._restartTor();
        return res.status(200).json({ success: true, setting: name, value, tor: this._torStatus() });
      }

      if (settingName === 'HTTP_SHARED_MODE') {
        const envIf = process.env.FABRIC_HUB_INTERFACE || process.env.INTERFACE;
        if (envIf && String(envIf).trim()) {
          return res.status(200).json({
            success: true,
            setting: name,
            value,
            httpRebind: 'skipped',
            httpRebindReason: 'FABRIC_HUB_INTERFACE or INTERFACE is set; restart the hub to change bind address.'
          });
        }
        res.status(200).json({
          success: true,
          setting: name,
          value,
          httpRebind: 'scheduled',
          message: 'HTTP listener will rebind shortly; WebSocket clients will disconnect and reconnect.'
        });
        if (!this._httpRebindLock) this._httpRebindLock = Promise.resolve();
        this._httpRebindLock = this._httpRebindLock
          .then(() => this._rebindHttpForSharedModeIfChanged())
          .catch((err) => {
            console.error('[HUB] HTTP_SHARED_MODE rebind failed:', err && err.message ? err.message : err);
          });
        return;
      }

      return res.status(200).json({ success: true, setting: name, value });
    });
  }

  _torStoreDir () {
    return path.join(resolveStorePath((this.settings && this.settings.fs && this.settings.fs.path) || 'stores/hub'), 'tor');
  }

  /**
   * `http://<address>.onion` while the onion service is on (the key is created
   * on first use, so the origin is known before Tor starts), else null.
   * @returns {(string|null)}
   */
  torOrigin () {
    if (this.tor && this.tor.address) return `http://${this.tor.address}`;
    if (!normalizeTorSettings(this.settings.tor).enable) return null;
    try {
      return `http://${loadOrCreateOnionKey(path.join(this._torStoreDir(), 'hidden_service')).address}`;
    } catch (err) {
      console.warn('[HUB:TOR] Cannot read the onion key:', err && err.message ? err.message : err);
      return null;
    }
  }

  _torStatus () {
    if (this.tor) return this.tor.status();
    const tor = normalizeTorSettings(this.settings.tor);
    return { enabled: tor.enable, mode: tor.mode, state: 'stopped', address: null, origin: null, bootstrap: 0, error: null, ports: [], advertise: tor.advertise };
  }

  /** (Re)start the onion service from `settings.tor`; stops it when disabled. */
  async _restartTor () {
    if (this.tor) {
      const previous = this.tor;
      this.tor = null;
      try {
        await previous.stop();
      } catch (err) {
        console.warn('[HUB:TOR] Stop failed:', err && err.message ? err.message : err);
      }
    }
    const settings = normalizeTorSettings(this.settings.tor);
    if (!settings.enable) return null;
    const tor = new HubTor({
      settings,
      dir: this._torStoreDir(),
      httpServer: () => (this.http ? this.http.http : null),
      peer: this.settings.listen === false ? null : { port: Number(this.settings.port), interface: this.settings.interface }
    });
    tor.on('log', (message) => console.log('[HUB:TOR]', message));
    tor.on('warning', (message) => console.warn('[HUB:TOR]', message));
    tor.on('ready', (status) => {
      const peer = status.ports.find((p) => p !== 80);
      console.log('[HUB:TOR]', `Onion service ready: ${status.origin}${peer ? ` (Fabric peer ${status.address}:${peer})` : ''}`);
    });
    this.tor = tor;
    await tor.start();
    return tor;
  }

  /**
   * `GET /services/tor`: full status for an admin; others see the address only
   * when `tor.advertise` is on and the service is running.
   */
  _handleTorServiceRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const status = this._torStatus();
      if (this._isSetupAdminRequest(req)) return res.status(200).json(Object.assign({ service: 'tor' }, status));
      const shown = status.advertise && status.state === 'running';
      return res.status(200).json({
        service: 'tor',
        address: shown ? status.address : null,
        origin: shown ? status.origin : null
      });
    });
  }

  /**
   * Apply HTTP bind interface from persisted HTTP_SHARED_MODE (127.0.0.1 vs 0.0.0.0).
   * No-op when FABRIC_HUB_INTERFACE / INTERFACE env overrides (handled at process start).
   */
  async _rebindHttpForSharedModeIfChanged () {
    const envIf = process.env.FABRIC_HUB_INTERFACE || process.env.INTERFACE;
    if (envIf && String(envIf).trim()) return;

    const raw = this.setup.getSetting('HTTP_SHARED_MODE');
    const shared = isHttpSharedModeEnabled(raw);
    const nextIf = shared ? '0.0.0.0' : '127.0.0.1';

    const cur = String(
      this.http.settings.interface != null && this.http.settings.interface !== ''
        ? this.http.settings.interface
        : (this.http.settings.host || '0.0.0.0')
    );
    if (cur === nextIf) {
      if (this.settings && this.settings.http) this.settings.http.interface = nextIf;
      return;
    }

    this.http.settings.interface = nextIf;
    this.http.interface = nextIf;
    if (this.settings && this.settings.http) {
      this.settings.http.interface = nextIf;
    }

    const { rebindFabricHttpListen } = require('../functions/fabricHttpRebind');
    console.log('[FABRIC:HUB] Rebinding HTTP from %s to %s (port %s)', cur, nextIf, this.http.settings.port);
    await rebindFabricHttpListen(this.http);
    console.log('[FABRIC:HUB] HTTP listener active on %s:%s', nextIf, this.http.settings.port);
  }

  _handleSettingsRefreshRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const token = SetupService.extractBearerToken(req) || (req.body && req.body.token);
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Current token required for refresh.' });
      }
      try {
        const result = await this.setup.refreshAdminToken(token);
        return res.status(200).json(result);
      } catch (err) {
        return res.status(401).json({ error: 'Unauthorized', message: err && err.message ? err.message : 'Invalid or expired token.' });
      }
    });
  }

  /**
   * Lightweight getblock(+stats) summary for explorer / chain scroller tiles.
   * @param {object} bitcoin
   * @param {string} hash
   * @returns {Promise<object|null>}
   */
  async _summarizeBitcoinBlockByHash (bitcoin, hash) {
    const { summarizeBitcoinBlock } = require('../functions/bitcoinBlockSummary');
    const h = String(hash || '').trim();
    if (!bitcoin || !h) return null;
    try {
      const block = await bitcoin._makeRPCRequest('getblock', [h, 1]);
      let stats = null;
      try {
        stats = await bitcoin._makeRPCRequest('getblockstats', [h]);
      } catch (_) { /* older nodes may lack getblockstats */ }
      return summarizeBitcoinBlock(block, stats);
    } catch (_) {
      return null;
    }
  }

  /**
   * Inclusive height window of block summaries (ascending by height).
   * @param {object} bitcoin
   * @param {{ fromHeight: number, toHeight: number }} range
   * @returns {Promise<object[]>}
   */
  async _listBitcoinBlockSummaries (bitcoin, range = {}) {
    const fromHeight = Math.max(0, Math.floor(Number(range.fromHeight)));
    const toHeight = Math.max(fromHeight, Math.floor(Number(range.toHeight)));
    if (!bitcoin || !Number.isFinite(fromHeight) || !Number.isFinite(toHeight)) return [];
    const heights = [];
    for (let height = fromHeight; height <= toHeight; height++) heights.push(height);
    const rows = await Promise.all(heights.map(async (height) => {
      try {
        const hash = await bitcoin._makeRPCRequest('getblockhash', [height]);
        return this._summarizeBitcoinBlockByHash(bitcoin, hash);
      } catch (_) {
        return null;
      }
    }));
    return rows.filter(Boolean);
  }

  _handleBitcoinBlocksListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      const aroundRaw = req && req.query ? req.query.around : null;
      const around = aroundRaw != null && String(aroundRaw).trim() !== ''
        ? Math.floor(Number(aroundRaw))
        : NaN;

      if (Number.isFinite(around) && around >= 0) {
        if (!bitcoin) {
          return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
        }
        const { bitcoinBlockWindowRange } = require('../functions/bitcoinBlockSummary');
        let tipHeight = null;
        try {
          const tip = await bitcoin._makeRPCRequest('getblockcount', []);
          tipHeight = tip != null && Number.isFinite(Number(tip)) ? Number(tip) : null;
        } catch (_) { /* ignore */ }
        const before = req.query && req.query.before != null ? Number(req.query.before) : 10;
        const after = req.query && req.query.after != null ? Number(req.query.after) : 2;
        const range = bitcoinBlockWindowRange({ around, before, after, tipHeight });
        if (!range) {
          return res.status(400).json({ status: 'error', message: 'Valid around height is required.' });
        }
        const blocks = await this._listBitcoinBlockSummaries(bitcoin, range);
        return res.json(blocks);
      }

      const status = await this._collectBitcoinStatus({ force: true });
      if (!status || !status.available) {
        return res.status(503).json(status || { status: 'error', message: 'Bitcoin service unavailable' });
      }
      const limit = Math.max(1, Math.min(100, Number(req.query.limit || 25)));
      const blocks = (status.recentBlocks || []).slice(0, limit);
      return res.json(blocks);
    });
  }

  _handleBitcoinGenerateBlockRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({ status: 'error', message: 'Admin token required for block generation.' });
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
    if (bitcoin.network !== 'regtest') {
      return res.status(400).json({ status: 'error', message: 'Block generation is only available on regtest.' });
    }

    const body = req.body || {};
    return Promise.resolve()
      .then(async () => {
        const count = Math.max(1, Math.min(10, Number(body.count || 1)));
        // Always use Hub's wallet for block generation so coinbase goes to the Hub.
        const address = await bitcoin.getUnusedAddress();
        const hashes = [];

        for (let i = 0; i < count; i++) {
          const generated = await bitcoin._makeRPCRequest('generatetoaddress', [1, address]);
          if (Array.isArray(generated)) hashes.push(...generated);
          else if (generated) hashes.push(generated);
        }

        await this._collectBitcoinStatus({ force: true });
        return res.json({
          status: 'success',
          network: bitcoin.network,
          address,
          count,
          blockHashes: hashes
        });
      })
      .catch((error) => {
        return res.status(500).json({
          status: 'error',
          message: error && error.message ? error.message : String(error)
        });
      });
  }

  _handleBitcoinPeersListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) {
        return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      }
      const peers = await bitcoin._makeRPCRequest('getpeerinfo', []).catch(() => []);
      return res.json(Array.isArray(peers) ? peers : []);
    });
  }

  _handleBitcoinNetworkInfoRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) {
        return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      }
      const [networkInfo, blockchain, deployments] = await Promise.all([
        bitcoin._makeRPCRequest('getnetworkinfo', []).catch(() => null),
        bitcoin._makeRPCRequest('getblockchaininfo', []).catch(() => null),
        bitcoin._makeRPCRequest('getdeploymentinfo', []).catch(() => null)
      ]);
      return res.json({ networkInfo, blockchain, deployments });
    });
  }

  _handleBitcoinBroadcastRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({ status: 'error', message: 'Admin token required to broadcast raw transactions.' });
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const hex = String(body.hex || body.txhex || body.transaction || '').replace(/\s+/g, '');
    if (!hex) return res.status(400).json({ status: 'error', message: 'hex (raw transaction) is required.' });
    return Promise.resolve()
      .then(async () => {
        const txid = await bitcoin._makeRPCRequest('sendrawtransaction', [hex]);
        await this._collectBitcoinStatus({ force: true });
        return res.json({ status: 'success', txid });
      })
      .catch((error) => {
        return res.status(400).json({
          status: 'error',
          message: error && error.message ? error.message : String(error)
        });
      });
  }

  _loadCrowdfundingCampaignsIfNeeded () {
    if (this._crowdfundingLoaded) return;
    this._crowdfundingLoaded = true;
    try {
      if (!this.fs || typeof this.fs.readFile !== 'function') return;
      const raw = this.fs.readFile('bitcoin/crowdfunding.json');
      if (!raw) return;
      const j = JSON.parse(raw);
      const c = j && j.campaigns && typeof j.campaigns === 'object' ? j.campaigns : {};
      for (const [k, v] of Object.entries(c)) {
        if (v && typeof v === 'object') this._crowdfundingCampaigns.set(k, v);
      }
    } catch (_) {
      /* missing or invalid file */
    }
  }

  _persistCrowdfundingCampaigns () {
    try {
      if (!this.fs || typeof this.fs.publish !== 'function') return;
      const campaigns = Object.fromEntries(this._crowdfundingCampaigns);
      this.fs.publish('bitcoin/crowdfunding.json', { campaigns, updatedAt: Date.now() });
    } catch (e) {
      console.warn('[HUB] bitcoin/crowdfunding.json persist failed:', e && e.message ? e.message : e);
    }
  }

  _hubIdentityPriv32 () {
    const key = this.agent && this.agent.key;
    const priv = key && key.keypair && typeof key.keypair.getPrivate === 'function'
      ? key.keypair.getPrivate('bytes')
      : null;
    if (!priv || !Buffer.isBuffer(priv) || priv.length !== 32) return null;
    return priv;
  }

  _publicCrowdfundingView (c) {
    if (!c || typeof c !== 'object') return null;
    return {
      campaignId: c.campaignId,
      title: c.title || '',
      address: c.address,
      networkName: c.networkName,
      goalSats: c.goalSats,
      minContributionSats: c.minContributionSats,
      refundLocktimeHeight: c.refundLocktimeHeight,
      beneficiaryPubkeyHex: c.beneficiaryPubkeyHex,
      arbiterPubkeyHex: c.arbiterPubkeyHex,
      payoutScriptHex: c.payoutScriptHex,
      refundScriptHex: c.refundScriptHex,
      outputScriptHex: c.outputScriptHex,
      createdAt: c.createdAt,
      scheme: 'taproot-crowdfund-v1',
      notes: 'Payout requires beneficiary + Hub arbiter Schnorr signatures (2-of-2). Goal/min are committed in the payout tapleaf; aggregate ≥ goal is enforced before unsigned PSBT is returned. Each UTXO must be ≥ minContributionSats. Bitcoin cannot sum separate UTXOs inside Script; refund path is arbiter-only after CLTV.'
    };
  }

  async _crowdfundingScanInputs (bitcoin, campaign) {
    const scanObj = `addr(${campaign.address})`;
    const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
    const unspents = (result && Array.isArray(result.unspents)) ? result.unspents : [];
    const inputs = [];
    let totalSats = 0;
    for (const u of unspents) {
      const sats = Math.round(Number(u.amount || 0) * 100000000);
      if (!Number.isFinite(sats) || sats <= 0) continue;
      if (sats < Number(campaign.minContributionSats || 0)) {
        const err = new Error(
          `UTXO ${u.txid}:${u.vout} pays ${sats} sats; minContributionSats is ${campaign.minContributionSats}.`
        );
        err.code = 'MIN_CONTRIBUTION';
        throw err;
      }
      totalSats += sats;
      const rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [u.txid, false]);
      inputs.push({ txHex: rawHex, vout: u.vout });
    }
    return { inputs, totalSats, unspents };
  }

  _handleBitcoinCrowdfundingListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      this._loadCrowdfundingCampaignsIfNeeded();
      const rows = Array.from(this._crowdfundingCampaigns.values())
        .map((c) => this._publicCrowdfundingView(c))
        .filter(Boolean);
      return res.json({ campaigns: rows, count: rows.length });
    });
  }

  _handleBitcoinCrowdfundingCreateRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({ status: 'error', message: 'Admin token required to create crowdfunding campaigns.' });
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const beneficiaryHex = String(body.beneficiaryPubkeyHex || body.beneficiaryPubkey || '').trim().toLowerCase();
    const title = String(body.title || 'Crowdfund').trim().slice(0, 200);
    const goalSats = Math.round(Number(body.goalSats || 0));
    const minContributionSats = Math.round(Number(body.minContributionSats || body.minSats || 0));
    let refundAfterBlocks = Math.round(Number(body.refundAfterBlocks || 1008));
    if (!Number.isFinite(refundAfterBlocks) || refundAfterBlocks < 48) refundAfterBlocks = 1008;
    if (!Number.isFinite(goalSats) || goalSats < 1000) {
      return res.status(400).json({ status: 'error', message: 'goalSats must be at least 1000.' });
    }
    if (!Number.isFinite(minContributionSats) || minContributionSats < 546) {
      return res.status(400).json({ status: 'error', message: 'minContributionSats must be at least 546 (dust).' });
    }
    if (minContributionSats > goalSats) {
      return res.status(400).json({ status: 'error', message: 'minContributionSats cannot exceed goalSats.' });
    }
    const arbBuf = this._sellerHtlcPubkeyCompressed();
    if (!arbBuf) {
      return res.status(503).json({ status: 'error', message: 'Hub identity pubkey unavailable for arbiter role.' });
    }
    let benBuf;
    try {
      benBuf = crowdfundingTaproot.parseCompressedPubkey33(beneficiaryHex);
    } catch (e) {
      return res.status(400).json({ status: 'error', message: e && e.message ? e.message : 'Invalid beneficiary pubkey.' });
    }
    return Promise.resolve()
      .then(async () => {
        const height = await bitcoin._makeRPCRequest('getblockcount', []);
        const refundLocktimeHeight = height + refundAfterBlocks;
        const built = crowdfundingTaproot.buildCrowdfundP2tr({
          networkName: bitcoin.network || 'regtest',
          beneficiaryPubkeyCompressed: benBuf,
          arbiterPubkeyCompressed: arbBuf,
          goalSats,
          minContributionSats,
          refundLocktimeHeight
        });
        const campaignId = crypto.randomBytes(12).toString('hex');
        const campaign = {
          campaignId,
          title,
          address: built.address,
          networkName: bitcoin.network || 'regtest',
          goalSats: built.goalSats,
          minContributionSats: built.minContributionSats,
          refundLocktimeHeight: built.refundLocktimeHeight,
          beneficiaryPubkeyHex: benBuf.toString('hex'),
          arbiterPubkeyHex: arbBuf.toString('hex'),
          payoutScriptHex: built.payoutScript.toString('hex'),
          refundScriptHex: built.refundScript.toString('hex'),
          outputScriptHex: built.output.toString('hex'),
          createdAt: Date.now()
        };
        this._loadCrowdfundingCampaignsIfNeeded();
        this._crowdfundingCampaigns.set(campaignId, campaign);
        this._persistCrowdfundingCampaigns();
        return res.json({ status: 'success', campaign: this._publicCrowdfundingView(campaign) });
      })
      .catch((err) => res.status(400).json({
        status: 'error',
        message: err && err.message ? err.message : String(err)
      }));
  }

  /**
   * GET .../campaigns/:id/acp-donation-psbt?amountSats=
   * Outputs-only PSBT: one output to the campaign vault; donors add inputs with SIGHASH_ALL|ANYONECANPAY.
   */
  _handleBitcoinCrowdfundingAcpDonationPsbtRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      this._loadCrowdfundingCampaignsIfNeeded();
      const id = String((req.params && req.params.campaignId) || '').trim();
      const c = this._crowdfundingCampaigns.get(id);
      if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
      const amountSats = Math.round(Number((req.query && req.query.amountSats) || 0));
      const minC = Math.round(Number(c.minContributionSats || 546));
      if (!Number.isFinite(amountSats) || amountSats < minC) {
        return res.status(400).json({
          status: 'error',
          message: `amountSats must be >= campaign minContributionSats (${minC}).`
        });
      }
      const crowdfundingAcp = require('../functions/crowdfundingAcpTemplate');
      let built;
      try {
        built = crowdfundingAcp.buildAcpCrowdfundDonationPsbt({
          networkName: c.networkName || 'regtest',
          campaignAddress: c.address,
          donationOutputSats: amountSats
        });
      } catch (e) {
        return res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) });
      }
      return res.json({
        status: 'success',
        campaignId: id,
        psbtBase64: built.psbtBase64,
        donationOutputSats: built.donationOutputSats,
        campaignAddress: built.campaignAddress,
        note: 'Add donor inputs and sign each with SIGHASH_ALL|ANYONECANPAY (0x81); merge PSBTs until fee is covered, then finalize and broadcast.'
      });
    });
  }

  _handleBitcoinCrowdfundingGetRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      this._loadCrowdfundingCampaignsIfNeeded();
      const id = String((req.params && req.params.campaignId) || '').trim();
      const c = this._crowdfundingCampaigns.get(id);
      if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
      const bitcoin = this._getBitcoinService();
      let balanceSats = 0;
      let unspentCount = 0;
      let vaultUtxos = [];
      if (bitcoin) {
        try {
          const scanObj = `addr(${c.address})`;
          const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
          const unspents = (result && Array.isArray(result.unspents)) ? result.unspents : [];
          unspentCount = unspents.length;
          for (const u of unspents) {
            const amt = Math.round(Number(u.amount || 0) * 100000000);
            balanceSats += Number.isFinite(amt) ? amt : 0;
            if (u && u.txid) {
              vaultUtxos.push({
                txid: String(u.txid),
                vout: u.vout != null ? Number(u.vout) : 0,
                amountSats: Number.isFinite(amt) ? amt : 0
              });
            }
          }
        } catch (_) { /* optional */ }
      }
      const view = this._publicCrowdfundingView(c);
      return res.json({
        ...view,
        balanceSats,
        unspentCount,
        vaultUtxos,
        goalMet: balanceSats >= Number(c.goalSats || 0)
      });
    });
  }

  _handleBitcoinCrowdfundingPayoutPsbtRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      this._loadCrowdfundingCampaignsIfNeeded();
      const id = String((req.params && req.params.campaignId) || '').trim();
      const c = this._crowdfundingCampaigns.get(id);
      if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
      const dest = String((req.query && req.query.destination) || (req.query && req.query.to) || '').trim();
      const feeSats = Math.max(1, Math.round(Number((req.query && req.query.feeSats) || 1000)));
      if (!dest) return res.status(400).json({ status: 'error', message: 'Query destination (or to) — bech32 payout address — is required.' });
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      let scan;
      try {
        scan = await this._crowdfundingScanInputs(bitcoin, c);
      } catch (e) {
        const status = e && e.code === 'MIN_CONTRIBUTION' ? 400 : 500;
        return res.status(status).json({ status: 'error', message: e && e.message ? e.message : String(e) });
      }
      if (scan.totalSats < c.goalSats) {
        return res.status(400).json({
          status: 'error',
          message: `Raised ${scan.totalSats} sats; goal is ${c.goalSats} sats.`,
          balanceSats: scan.totalSats,
          goalSats: c.goalSats
        });
      }
      if (scan.inputs.length === 0) {
        return res.status(400).json({ status: 'error', message: 'No UTXOs at campaign address.' });
      }
      let prep;
      try {
        prep = crowdfundingTaproot.prepareCrowdfundPayoutPsbt({
          networkName: c.networkName || bitcoin.network || 'regtest',
          inputs: scan.inputs,
          paymentAddress: c.address,
          payoutScript: Buffer.from(c.payoutScriptHex, 'hex'),
          refundScript: Buffer.from(c.refundScriptHex, 'hex'),
          destinationAddress: dest,
          feeSats,
          goalSats: c.goalSats
        });
      } catch (e) {
        return res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) });
      }
      return res.json({
        status: 'success',
        campaignId: c.campaignId,
        psbtBase64: prep.psbtBase64,
        totalInputSats: prep.totalInputSats,
        destSats: prep.destSats,
        feeSats: prep.feeSats,
        inputCount: prep.inputCount,
        next: 'Beneficiary signs the PSBT, then POST .../payout-sign-arbiter with adminToken, or merge signatures offline and POST .../payout-broadcast.'
      });
    });
  }

  /**
   * POST body: `{ psbtBase64 }` — PSBT after beneficiary signed all inputs (tapscript path).
   * Hub adds arbiter Schnorr sigs via `crowdfundingTaproot.signAllInputsWithKey` (same order as finalize).
   */
  _handleBitcoinCrowdfundingPayoutSignArbiterRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({ status: 'error', message: 'Admin token required.' });
    }
    this._loadCrowdfundingCampaignsIfNeeded();
    const id = String((req.params && req.params.campaignId) || '').trim();
    const c = this._crowdfundingCampaigns.get(id);
    if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const psbtB64 = String(body.psbtBase64 || body.psbt || '').trim();
    if (!psbtB64) return res.status(400).json({ status: 'error', message: 'psbtBase64 is required.' });
    const priv = this._hubIdentityPriv32();
    if (!priv) return res.status(503).json({ status: 'error', message: 'Hub cannot sign (no identity private key).' });
    const arb = this._sellerHtlcPubkeyCompressed();
    if (!arb || arb.toString('hex') !== c.arbiterPubkeyHex) {
      return res.status(503).json({ status: 'error', message: 'Hub key does not match campaign arbiter.' });
    }
    try {
      const bitcoin = require('bitcoinjs-lib');
      const { Psbt } = bitcoin;
      const psbt = Psbt.fromBase64(psbtB64, { network: crowdfundingTaproot.networkForFabricName(c.networkName) });
      crowdfundingTaproot.signAllInputsWithKey(psbt, priv);
      return res.json({ status: 'success', campaignId: id, psbtBase64: psbt.toBase64() });
    } catch (e) {
      return res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) });
    }
  }

  /**
   * POST body: `{ psbtBase64 }` — fully signed payout PSBT (beneficiary + arbiter).
   * Validates inputs pay the campaign vault, `crowdfundingTaproot.finalizeCrowdfundPayoutPsbt`, then `sendrawtransaction`.
   */
  _handleBitcoinCrowdfundingPayoutBroadcastRequest (req, res) {
    this._loadCrowdfundingCampaignsIfNeeded();
    const id = String((req.params && req.params.campaignId) || '').trim();
    const c = this._crowdfundingCampaigns.get(id);
    if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const psbtB64 = String(body.psbtBase64 || body.psbt || '').trim();
    if (!psbtB64) return res.status(400).json({ status: 'error', message: 'psbtBase64 is required.' });
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
    const wantOut = Buffer.from(c.outputScriptHex, 'hex');
    let psbt;
    try {
      const bitcoinjs = require('bitcoinjs-lib');
      const { Psbt } = bitcoinjs;
      psbt = Psbt.fromBase64(psbtB64, { network: crowdfundingTaproot.networkForFabricName(c.networkName) });
      for (let i = 0; i < psbt.inputCount; i++) {
        const inp = psbt.data.inputs[i];
        const wu = inp && inp.witnessUtxo;
        if (!wu || !(wu.script instanceof Uint8Array) || Buffer.compare(wu.script, wantOut) !== 0) {
          return res.status(400).json({ status: 'error', message: `Input ${i} is not a UTXO for this campaign address.` });
        }
      }
      crowdfundingTaproot.finalizeCrowdfundPayoutPsbt(psbt);
    } catch (e) {
      return res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) });
    }
    const { txHex } = crowdfundingTaproot.extractPsbtTransaction(psbt);
    return Promise.resolve()
      .then(() => bitcoin._makeRPCRequest('sendrawtransaction', [txHex]))
      .then((sent) => {
        try {
          this._mergePersistedTxLabel(sent, 'crowdfunding_payout', { campaignId: id });
        } catch (_) {}
        return res.json({ status: 'success', txid: sent, campaignId: id });
      })
      .catch((e) => res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) }));
  }

  _handleBitcoinCrowdfundingRefundPrepareRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({ status: 'error', message: 'Admin token required.' });
    }
    this._loadCrowdfundingCampaignsIfNeeded();
    const id = String((req.params && req.params.campaignId) || '').trim();
    const c = this._crowdfundingCampaigns.get(id);
    if (!c) return res.status(404).json({ status: 'error', message: 'Unknown campaign.' });
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    const dest = String(body.destinationAddress || body.toAddress || '').trim();
    const fundedTxid = String(body.fundedTxid || body.txid || '').trim();
    const feeSats = Math.max(1, Math.round(Number(body.feeSats || 1000)));
    let vout = body.vout != null ? Number(body.vout) : null;
    if (!dest || !fundedTxid) {
      return res.status(400).json({ status: 'error', message: 'destinationAddress and fundedTxid are required.' });
    }
    const bitcoin = this._getBitcoinService();
    if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
    return Promise.resolve()
      .then(async () => {
        const height = await bitcoin._makeRPCRequest('getblockcount', []);
        if (height < c.refundLocktimeHeight) {
          const wait = c.refundLocktimeHeight - height;
          return res.status(400).json({
            status: 'error',
            message: `Refund path unlocks at block height ${c.refundLocktimeHeight}; current tip is ${height}. Wait ${wait} more block${wait === 1 ? '' : 's'}.`
          });
        }
        const rawHex = await bitcoin._makeRPCRequest('getrawtransaction', [fundedTxid, false]);
        const tx = require('bitcoinjs-lib').Transaction.fromHex(rawHex);
        if (vout == null || !Number.isFinite(vout)) {
          vout = crowdfundingTaproot.findP2trVoutForAddress(tx, c.address, crowdfundingTaproot.networkForFabricName(c.networkName));
        }
        if (vout < 0) {
          return res.status(400).json({ status: 'error', message: 'Funding tx has no output paying the campaign P2TR address.' });
        }
        const prep = crowdfundingTaproot.prepareCrowdfundRefundPsbt({
          networkName: c.networkName || bitcoin.network || 'regtest',
          fundedTxHex: rawHex,
          paymentAddress: c.address,
          payoutScript: Buffer.from(c.payoutScriptHex, 'hex'),
          refundScript: Buffer.from(c.refundScriptHex, 'hex'),
          refundLocktimeHeight: c.refundLocktimeHeight,
          destinationAddress: dest,
          feeSats
        });
        const priv = this._hubIdentityPriv32();
        if (!priv) return res.status(503).json({ status: 'error', message: 'Hub cannot sign refund.' });
        crowdfundingTaproot.signAllInputsWithKey(prep.psbt, priv);
        crowdfundingTaproot.finalizeCrowdfundRefundPsbt(prep.psbt);
        const { txHex, txid } = crowdfundingTaproot.extractPsbtTransaction(prep.psbt);
        return res.json({
          status: 'success',
          campaignId: id,
          txHex,
          txid,
          locktime: prep.locktime,
          message: 'Signed refund tx (arbiter). Broadcast via POST /services/bitcoin/broadcast with admin token or sendrawtransaction.'
        });
      })
      .catch((e) => res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) }));
  }

  _handleBitcoinBlockByHeightRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const heightParam = req && req.params ? req.params.height : null;
      const height = parseInt(heightParam, 10);
      if (isNaN(height) || height < 0) return res.status(400).json({ status: 'error', message: 'Valid block height is required.' });
      const hash = await bitcoin._makeRPCRequest('getblockhash', [height]);
      const block = await bitcoin._makeRPCRequest('getblock', [hash, 2]);
      return res.json(block);
    });
  }

  _handleBitcoinBlockViewRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const hash = req && req.params ? req.params.blockhash : null;
      if (!hash) return res.status(400).json({ status: 'error', message: 'Block hash is required.' });
      const block = await bitcoin._makeRPCRequest('getblock', [hash, 2]);
      return res.json(block);
    });
  }

  _handleBitcoinTransactionsListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const limit = Math.max(1, Math.min(100, Number(req.query.limit || 25)));
      const verbose = await bitcoin._makeRPCRequest('getrawmempool', [true]).catch(() => ({}));
      const txids = Object.keys(verbose || {})
        .sort((a, b) => Number((verbose[b] && verbose[b].time) || 0) - Number((verbose[a] && verbose[a].time) || 0))
        .slice(0, limit);

      const transactions = await Promise.all(txids.map(async (txid) => {
        try {
          const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
          return {
            ...tx,
            confirmations: 0,
            blockhash: null,
            height: null,
            time: (verbose[txid] && verbose[txid].time) || tx.time || null
          };
        } catch (e) {
          return null;
        }
      }));

      return res.json(transactions.filter(Boolean));
    });
  }

  _handleBitcoinTransactionViewRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const txhash = req && req.params ? req.params.txhash : null;
      if (!txhash) return res.status(400).json({ status: 'error', message: 'Transaction hash is required.' });

      const q = req.query || {};
      const payAddr = String(q.address || q.to || '').trim();
      const paySats = Number(q.amountSats != null ? q.amountSats : 0);
      if (payAddr && Number.isFinite(paySats) && paySats > 0) {
        const detail = await this._l1PaymentVerificationDetail(bitcoin, String(txhash).trim(), payAddr, paySats);
        return res.json({
          verified: !!detail.verified,
          confirmations: detail.confirmations,
          inMempool: !!detail.inMempool,
          matchedSats: detail.matchedSats,
          network: bitcoin.network,
          txid: String(txhash).trim(),
          address: payAddr,
          amountSats: Math.round(paySats)
        });
      }

      try {
        const [tx, hex] = await Promise.all([
          bitcoin._makeRPCRequest('getrawtransaction', [txhash, true]),
          bitcoin._makeRPCRequest('getrawtransaction', [txhash, false])
        ]);
        return res.json({ ...tx, hex: hex || null });
      } catch (error) {
        if (error && error.code === -5) {
          return res.status(404).json({
            status: 'error',
            message: 'Transaction not found or txindex is disabled.',
            details: error.message
          });
        }
        throw error;
      }
    });
  }

  /**
   * Normalize xpub version bytes for the given network (regtest/testnet use testnet bytes).
   */
  _normalizeXpubForNetwork (xpub, network = 'mainnet') {
    if (!xpub || typeof xpub !== 'string') return xpub;
    try {
      const decoded = bs58check.decode(xpub);
      const bytes = Buffer.from(decoded);
      if (bytes.length < 4) return xpub;
      const MAINNET_XPUB = Buffer.from([0x04, 0x88, 0xB2, 0x1E]);
      const TESTNET_XPUB = Buffer.from([0x04, 0x35, 0x87, 0xCF]);
      const net = String(network || 'mainnet').toLowerCase();
      const target = (net === 'regtest' || net === 'testnet' || net === 'signet') ? TESTNET_XPUB : MAINNET_XPUB;
      const current = bytes.subarray(0, 4);
      if (current.equals(target)) return xpub;
      const remapped = Buffer.concat([target, bytes.subarray(4)]);
      return bs58check.encode(remapped);
    } catch (_) {
      return xpub;
    }
  }

  /**
   * `scantxoutset` over an account wallet: wpkh receive + change of the SegWit
   * account xpub and, when given, pkh + wpkh receive + change of the standard
   * account xpub. Each unspent is tagged `account` (`segwit` | `standard`) and
   * `script` (`wpkh` | `pkh`).
   * @param {object} bitcoin
   * @param {string} xpub SegWit account xpub (`m/84'/B'/n'`)
   * @param {string} [network]
   * @param {string} [standardXpub] Standard account xpub (`m/44'/B'/n'`)
   */
  async _scanWalletDescriptors (bitcoin, xpub, network = 'mainnet', standardXpub = '') {
    const normalizedXpub = this._normalizeXpubForNetwork(xpub, network);
    const normalizedStandard = standardXpub ? this._normalizeXpubForNetwork(standardXpub, network) : '';
    const descs = [
      { desc: `wpkh(${normalizedXpub}/0/*)`, account: 'segwit', script: 'wpkh' },
      { desc: `wpkh(${normalizedXpub}/1/*)`, account: 'segwit', script: 'wpkh' }
    ];
    if (normalizedStandard) {
      for (const script of ['pkh', 'wpkh']) {
        descs.push({ desc: `${script}(${normalizedStandard}/0/*)`, account: 'standard', script });
        descs.push({ desc: `${script}(${normalizedStandard}/1/*)`, account: 'standard', script });
      }
    }
    const scanKey = `${network}:${normalizedXpub}:${normalizedStandard}`;
    const fingerprints = {
      segwit: this._xpubFingerprintHex(normalizedXpub),
      standard: normalizedStandard ? this._xpubFingerprintHex(normalizedStandard) : ''
    };

    const existing = this._bitcoinScanInflight.get(scanKey);
    if (existing) return existing;

    const task = (async () => {
      const infos = await Promise.all(descs.map((d) => (
        bitcoin._makeRPCRequest('getdescriptorinfo', [d.desc]).catch(() => ({ descriptor: d.desc }))
      )));
      const scanObjects = descs.map((d, i) => ({ desc: (infos[i] && infos[i].descriptor) || d.desc, range: [0, 999] }));
      const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', scanObjects]);
      if (result && Array.isArray(result.unspents)) {
        result.unspents = result.unspents.map((u) => Object.assign({}, u, this._walletUnspentTags(u, fingerprints)));
      }
      return result;
    })();

    this._bitcoinScanInflight.set(scanKey, task);

    try {
      return await task;
    } finally {
      this._bitcoinScanInflight.delete(scanKey);
    }
  }

  /**
   * @param {string} xpub
   * @returns {string} Hex fingerprint of the key itself (the origin Core reports for its children), or ''.
   */
  _xpubFingerprintHex (xpub) {
    try {
      const bytes = Buffer.from(bs58check.decode(String(xpub)));
      if (bytes.length !== 78) return '';
      const pubkey = bytes.subarray(45, 78);
      const h160 = crypto.createHash('ripemd160').update(crypto.createHash('sha256').update(pubkey).digest()).digest();
      return h160.subarray(0, 4).toString('hex');
    } catch (_) {
      return '';
    }
  }

  /**
   * Account and script of a scanned unspent, from its descriptor's key origin.
   * @param {object} unspent
   * @param {{ segwit: string, standard: string }} fingerprints
   * @returns {{ account: string, script: string }}
   */
  _walletUnspentTags (unspent, fingerprints) {
    const desc = String((unspent && unspent.desc) || '');
    const script = /^pkh\(/i.test(desc) ? 'pkh' : 'wpkh';
    const origin = /\[([0-9a-f]{8})/i.exec(desc);
    const fp = origin ? origin[1].toLowerCase() : '';
    const account = fingerprints.standard && fp === fingerprints.standard ? 'standard' : 'segwit';
    return { account, script };
  }

  /**
   * Standard account xpub sent beside the SegWit one (`X-Fabric-Xpub-Standard`,
   * body `standardXpub`, or `?standardXpub=`). Only a well-formed extended
   * public key is accepted.
   * @param {object} req
   * @returns {string}
   */
  _bitcoinStandardXpubFromRequest (req) {
    const h = (req && req.headers) || {};
    const body = req && req.body && typeof req.body === 'object' ? req.body : null;
    const raw = (typeof h['x-fabric-xpub-standard'] === 'string' && h['x-fabric-xpub-standard'].trim()) ||
      (body && body.standardXpub != null && String(body.standardXpub).trim()) ||
      (req && req.query && req.query.standardXpub != null && String(req.query.standardXpub).trim()) ||
      '';
    if (!raw) return '';
    try {
      const bytes = Buffer.from(bs58check.decode(raw));
      return bytes.length === 78 && bytes[45] !== 0 ? raw : '';
    } catch (_) {
      return '';
    }
  }

  /**
   * Setup admin token from `Authorization: Bearer` or `?adminToken=` (GET ergonomics).
   * @param {object} req
   * @returns {string|null}
   */
  _extractOptionalAdminTokenFromRequest (req) {
    const bearer = SetupService.extractBearerToken(req);
    if (bearer) return bearer;
    const q = req.query && req.query.adminToken;
    if (q != null && String(q).trim()) return String(q).trim();
    return null;
  }

  /**
   * @param {object} req
   * @returns {boolean}
   */
  _isSetupAdminRequest (req) {
    const token = this._extractOptionalAdminTokenFromRequest(req);
    return !!(this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(token));
  }

  /**
   * @param {object} req
   * @param {object} res
   * @param {string} [message]
   * @returns {boolean} false when 403 already sent
   */
  _requireAdminTokenForHubWalletHttp (req, res, message) {
    const token = this._extractOptionalAdminTokenFromRequest(req);
    if (!this.setup || typeof this.setup.verifyAdminToken !== 'function' || !this.setup.verifyAdminToken(token)) {
      res.status(403).json({
        status: 'error',
        message: message || 'Admin token required to access the Hub node Bitcoin wallet.'
      });
      return false;
    }
    return true;
  }

  /**
   * When `settings.bitcoin.xpubQueryToken` is set (e.g. `FABRIC_BITCOIN_XPUB_QUERY_TOKEN`), HTTP watch-only
   * xpub routes that run `scantxoutset` — **`GET /services/bitcoin/xpub`**, **`GET /services/bitcoin/xpub/utxos`**,
   * **`GET /services/bitcoin/xpub/transactions`**, and legacy **`GET /services/bitcoin/wallets/:walletId`** with
   * **`?xpub=`** when `:walletId` ≠ the Hub wallet name — require this shared secret.
   * @param {object} req
   * @param {object} res
   * @returns {boolean} false when 403 already sent
   */
  _authorizeBitcoinXpubQueryHttp (req, res) {
    const required = this.settings.bitcoin && this.settings.bitcoin.xpubQueryToken
      ? String(this.settings.bitcoin.xpubQueryToken).trim()
      : '';
    if (!required) return true;

    const bearer = SetupService.extractBearerToken(req) || '';
    const qTok = req.query && (req.query.apiToken != null ? String(req.query.apiToken).trim() : '');
    const qXpub = req.query && (req.query.xpubQueryToken != null ? String(req.query.xpubQueryToken).trim() : '');
    const h = req.headers || {};
    const headerTok = (h['x-fabric-xpub-query-token'] || h['x-fabric-api-token'] || '');
    const headerStr = typeof headerTok === 'string' ? headerTok.trim() : '';

    const ok =
      timingSafeSha256Utf8Match(bearer, required) ||
      timingSafeSha256Utf8Match(qTok, required) ||
      timingSafeSha256Utf8Match(qXpub, required) ||
      timingSafeSha256Utf8Match(headerStr, required);
    if (ok) return true;

    res.status(403).json({
      status: 'error',
      message: 'Bitcoin xpub query token required for this hub. Send Authorization: Bearer <token>, ?apiToken=, ?xpubQueryToken=, or X-Fabric-Xpub-Query-Token matching FABRIC_BITCOIN_XPUB_QUERY_TOKEN.'
    });
    return false;
  }

  /**
   * Watch-only xpub balance (scantxoutset on BIP84 descriptors) + optional mempool amounts for ?addresses=
   * @param {object} bitcoin
   * @param {string} xpub
   * @param {string} addressesParam comma-separated watch addresses
   * @returns {Promise<object>} JSON fields (no walletId)
   */
  async _bitcoinXpubWatchSummaryPayload (bitcoin, xpub, addressesParam = '', standardXpub = '') {
    const network = bitcoin.network || 'regtest';
    const result = await this._scanWalletDescriptors(bitcoin, xpub, network, standardXpub);
    const totalBTC = result && typeof result.total_amount === 'number' ? result.total_amount : 0;
    const confirmedSats = Math.round(totalBTC * 100000000);

    let unconfirmedSats = 0;
    const ap = String(addressesParam || '').trim();
    if (ap) {
      const watchAddrs = new Set(ap.split(',').map((a) => String(a).trim()).filter(Boolean));
      if (watchAddrs.size > 0) {
        const mempoolTxids = await bitcoin._makeRPCRequest('getrawmempool', []).catch(() => []);
        for (const txid of (Array.isArray(mempoolTxids) ? mempoolTxids : []).slice(0, 100)) {
          try {
            const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]).catch(() => null);
            if (!tx || !Array.isArray(tx.vout)) continue;
            for (const v of tx.vout) {
              const addr = v.scriptPubKey && v.scriptPubKey.address ? String(v.scriptPubKey.address) : '';
              if (addr && watchAddrs.has(addr)) {
                unconfirmedSats += Math.round(Number(v.value || 0) * 100000000);
              }
            }
          } catch (_) {}
        }
      }
    }

    const totalSats = confirmedSats + unconfirmedSats;

    return {
      network,
      balanceSats: totalSats,
      confirmedSats,
      unconfirmedSats,
      summary: {
        trusted: confirmedSats / 100000000,
        untrustedPending: unconfirmedSats / 100000000,
        immature: 0
      },
      balance: totalSats / 100000000,
      unspents: (result && Array.isArray(result.unspents)) ? result.unspents : [],
      keysHeldByServer: false
    };
  }

  /**
   * @param {object} bitcoin
   * @param {string} xpub
   * @returns {Promise<object>} { network, utxos, keysHeldByServer }
   */
  async _bitcoinXpubWatchUtxosPayload (bitcoin, xpub, standardXpub = '') {
    const network = bitcoin.network || 'regtest';
    const result = await this._scanWalletDescriptors(bitcoin, xpub, network, standardXpub);
    const raw = (result && Array.isArray(result.unspents)) ? result.unspents : [];
    const utxos = raw.map((u) => ({
      txid: u.txid,
      vout: u.vout,
      amount: u.amount,
      amountSats: Math.round(Number(u.amount || 0) * 100000000),
      desc: u.desc,
      scriptPubKey: u.scriptPubKey,
      height: u.height,
      account: u.account,
      script: u.script
    }));
    return { network, utxos, keysHeldByServer: false };
  }

  /**
   * @param {object} bitcoin
   * @param {string} xpub
   * @param {string} addressesParam
   * @param {number} limit
   * @returns {Promise<object>} { network, transactions, keysHeldByServer }
   */
  async _bitcoinXpubWatchTransactionsPayload (bitcoin, xpub, addressesParam = '', limit = 50, standardXpub = '') {
    const network = bitcoin.network || 'regtest';
    const result = await this._scanWalletDescriptors(bitcoin, xpub, network, standardXpub);
    const unspents = (result && Array.isArray(result.unspents)) ? result.unspents : [];
    const confirmedTxids = new Set(unspents.map((u) => u.txid).filter(Boolean));

    const mempoolTxids = new Set();
    const ap = String(addressesParam || '').trim();
    if (ap) {
      const watchAddrs = new Set(ap.split(',').map((a) => String(a).trim()).filter(Boolean));
      if (watchAddrs.size > 0) {
        const mempool = await bitcoin._makeRPCRequest('getrawmempool', []).catch(() => []);
        for (const txid of (Array.isArray(mempool) ? mempool : []).slice(0, 100)) {
          if (confirmedTxids.has(txid)) continue;
          try {
            const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]).catch(() => null);
            if (!tx || !Array.isArray(tx.vout)) continue;
            for (const v of tx.vout) {
              const addr = v.scriptPubKey && v.scriptPubKey.address ? String(v.scriptPubKey.address) : '';
              if (addr && watchAddrs.has(addr)) {
                mempoolTxids.add(txid);
                break;
              }
            }
          } catch (_) {}
        }
      }
    }

    const allTxids = [...new Set([...confirmedTxids, ...mempoolTxids])].slice(0, limit);
    const watchAddrsForOurAmount = ap ? new Set(ap.split(',').map((a) => String(a).trim()).filter(Boolean)) : new Set();

    const transactions = await Promise.all(allTxids.map(async (txid) => {
      try {
        const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
        const totalOut = Array.isArray(tx.vout) ? tx.vout.reduce((acc, v) => acc + Number(v.value || 0), 0) : 0;
        let ourAmount = (unspents.filter((u) => u.txid === txid) || []).reduce((acc, u) => acc + Number(u.amount || 0), 0);
        if (ourAmount === 0 && watchAddrsForOurAmount.size > 0 && Array.isArray(tx.vout)) {
          for (const v of tx.vout) {
            const addr = v.scriptPubKey && v.scriptPubKey.address ? String(v.scriptPubKey.address) : '';
            if (addr && watchAddrsForOurAmount.has(addr)) ourAmount += Number(v.value || 0);
          }
        }
        return {
          txid,
          confirmations: tx.confirmations != null ? tx.confirmations : 0,
          blockhash: tx.blockhash || null,
          blocktime: tx.blocktime || null,
          time: tx.time || tx.blocktime || null,
          value: totalOut,
          ourAmount,
          vin: tx.vin || [],
          vout: tx.vout || []
        };
      } catch (e) {
        return null;
      }
    }));

    const sorted = transactions.filter(Boolean).sort((a, b) => {
      const at = Number(a.blocktime || a.time || 0);
      const bt = Number(b.blocktime || b.time || 0);
      return bt - at;
    });

    return {
      network,
      transactions: this._decorateTransactionsWithFabricLabels(sorted),
      keysHeldByServer: false
    };
  }

  /**
   * Resolve watch-only xpub from a request without preferring query strings
   * (which land in access logs). Order: `X-Fabric-Xpub` header → JSON body
   * `xpub` → `?xpub=` (legacy).
   * @param {object} req
   * @returns {string}
   */
  /** A JSON body field (POST keeps the wallet out of URLs and logs), else the query. */
  _bitcoinXpubBodyOrQuery (req, name) {
    const body = req && req.body && typeof req.body === 'object' ? req.body : null;
    if (body && body[name] != null) return body[name];
    return req && req.query ? req.query[name] : undefined;
  }

  /** Watched addresses as a comma list, from a JSON body (string or array) or `?addresses=`. */
  _bitcoinXpubAddressesFromRequest (req) {
    const raw = this._bitcoinXpubBodyOrQuery(req, 'addresses');
    if (Array.isArray(raw)) return raw.map((a) => String(a).trim()).filter(Boolean).join(',');
    return raw != null ? String(raw).trim() : '';
  }

  _bitcoinXpubFromRequest (req) {
    const h = (req && req.headers) || {};
    const headerRaw = h['x-fabric-xpub'] || h['x-fabric-xpub-key'] || '';
    const fromHeader = typeof headerRaw === 'string' ? headerRaw.trim() : '';
    if (fromHeader) return fromHeader;
    const body = req && req.body && typeof req.body === 'object' ? req.body : null;
    if (body && body.xpub != null) {
      const fromBody = String(body.xpub).trim();
      if (fromBody) return fromBody;
    }
    if (req && req.query && req.query.xpub != null) {
      return String(req.query.xpub).trim();
    }
    return '';
  }

  _handleBitcoinXpubSummaryRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const xpub = this._bitcoinXpubFromRequest(req);
      if (!xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub is required (prefer X-Fabric-Xpub header or JSON body; ?xpub= remains for legacy clients).'
        });
      }
      if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
      try {
        const addressesParam = this._bitcoinXpubAddressesFromRequest(req);
        const body = await this._bitcoinXpubWatchSummaryPayload(bitcoin, xpub, addressesParam, this._bitcoinStandardXpubFromRequest(req));
        return res.json(body);
      } catch (err) {
        if (this.settings.debug) console.error('[HUB] scantxoutset xpub API:', err && err.message);
        return res.status(500).json({
          status: 'error',
          message: 'Failed to fetch address-based balance. Ensure txindex is enabled if needed.',
          details: err && err.message ? err.message : String(err)
        });
      }
    });
  }

  _handleBitcoinXpubUtxosRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const xpub = this._bitcoinXpubFromRequest(req);
      if (!xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub is required (prefer X-Fabric-Xpub header or JSON body; ?xpub= remains for legacy clients).'
        });
      }
      if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
      try {
        const body = await this._bitcoinXpubWatchUtxosPayload(bitcoin, xpub, this._bitcoinStandardXpubFromRequest(req));
        return res.json(body);
      } catch (err) {
        if (this.settings.debug) console.error('[HUB] scantxoutset xpub UTXOs:', err && err.message);
        return res.status(500).json({
          status: 'error',
          message: 'Failed to list UTXOs for xpub. Ensure txindex is enabled.',
          details: err && err.message ? err.message : String(err)
        });
      }
    });
  }

  _handleBitcoinXpubTransactionsRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      const xpub = this._bitcoinXpubFromRequest(req);
      if (!xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub is required (prefer X-Fabric-Xpub header or JSON body; ?xpub= remains for legacy clients).'
        });
      }
      if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
      const limit = Math.max(1, Math.min(100, Number(this._bitcoinXpubBodyOrQuery(req, 'limit') || 50)));
      try {
        const addressesParam = this._bitcoinXpubAddressesFromRequest(req);
        const body = await this._bitcoinXpubWatchTransactionsPayload(bitcoin, xpub, addressesParam, limit, this._bitcoinStandardXpubFromRequest(req));
        return res.json(body);
      } catch (err) {
        if (this.settings.debug) console.error('[HUB] xpub transactions API:', err && err.message);
        return res.status(500).json({
          status: 'error',
          message: 'Failed to fetch wallet transactions. Ensure txindex is enabled.',
          details: err && err.message ? err.message : String(err)
        });
      }
    });
  }

  /**
   * Mempool payment summaries (same JSON shape as legacy GET /payments) filtered to txs paying watched addresses.
   * @param {object} bitcoin
   * @param {Set<string>} watchAddrs
   * @param {number} limit
   */
  async _filterMempoolPaymentSummariesForAddresses (bitcoin, watchAddrs, limit) {
    if (!watchAddrs || watchAddrs.size === 0) return [];
    const verbose = await bitcoin._makeRPCRequest('getrawmempool', [true]).catch(() => ({}));
    const txids = Object.keys(verbose || {})
      .sort((a, b) => Number((verbose[b] && verbose[b].time) || 0) - Number((verbose[a] && verbose[a].time) || 0));
    const out = [];
    for (const txid of txids) {
      if (out.length >= limit) break;
      try {
        const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
        if (!tx || !Array.isArray(tx.vout)) continue;
        let touches = false;
        for (const v of tx.vout) {
          const addr = v.scriptPubKey && v.scriptPubKey.address ? String(v.scriptPubKey.address) : '';
          if (addr && watchAddrs.has(addr)) {
            touches = true;
            break;
          }
        }
        if (!touches) continue;
        out.push({
          txid,
          time: (verbose[txid] && verbose[txid].time) || tx.time || null,
          fee: verbose[txid] && verbose[txid].fee != null ? verbose[txid].fee : null,
          vsize: verbose[txid] && verbose[txid].vsize != null ? verbose[txid].vsize : null,
          value: Array.isArray(tx.vout) ? tx.vout.reduce((acc, v) => acc + Number(v.value || 0), 0) : null
        });
      } catch (_) {}
    }
    return out;
  }

  _handleBitcoinWalletSummaryRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const walletId = (req.params && req.params.walletId) || (req.query && req.query.walletId) || bitcoin.walletName;
      const xpub = this._bitcoinXpubFromRequest(req);

      const isHubWallet = walletId && String(walletId) === String(bitcoin.walletName);
      const isClientWallet = !isHubWallet && xpub;

      if (isClientWallet) {
        if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
        try {
          const addressesParam = this._bitcoinXpubAddressesFromRequest(req);
          const body = await this._bitcoinXpubWatchSummaryPayload(bitcoin, xpub, addressesParam, this._bitcoinStandardXpubFromRequest(req));
          return res.json({ ...body, walletId });
        } catch (err) {
          if (this.settings.debug) console.error('[HUB] scantxoutset for client wallet:', err && err.message);
          return res.status(500).json({
            status: 'error',
            message: 'Failed to fetch address-based balance. Ensure txindex is enabled if needed.',
            details: err && err.message ? err.message : String(err)
          });
        }
      }

      if (!isHubWallet && !xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub required for non-Hub wallet lookup. Provide ?xpub=... for watch-only balance.'
        });
      }

      if (!this._requireAdminTokenForHubWalletHttp(req, res)) return;

      const balances = await bitcoin.getBalances().catch(() => ({}));
      const trustedBTC = balances && balances.trusted != null ? balances.trusted : 0;
      const untrustedBTC = balances && balances.untrusted_pending != null ? balances.untrusted_pending : 0;
      const trustedSats = Math.round(trustedBTC * 100000000);
      const untrustedSats = Math.round(untrustedBTC * 100000000);
      const summary = {
        walletId: String(walletId || bitcoin.walletName),
        network: bitcoin.network,
        balances: balances || {},
        balanceSats: trustedSats,
        confirmedSats: trustedSats,
        unconfirmedSats: untrustedSats,
        summary: {
          trusted: trustedBTC,
          untrustedPending: untrustedBTC,
          immature: balances && balances.immature != null ? balances.immature : 0
        }
      };
      return res.json(summary);
    });
  }

  _handleBitcoinWalletAddressRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res)) return;
      const address = await bitcoin.getUnusedAddress();
      return res.json({
        walletId: (req.params && req.params.walletId) || (req.query && req.query.walletId) || bitcoin.walletName,
        network: bitcoin.network,
        address
      });
    });
  }

  /**
   * Full address info for explorer: balance, unspents, recent txids.
   * Compatible with Fabric CLI and Blockstream-style chain_stats/mempool_stats.
   */
  _handleBitcoinAddressInfoRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const address = (req.params && req.params.address) || '';
      const raw = String(address || '').trim();
      if (!raw) return res.status(400).json({ status: 'error', message: 'Address is required.' });

      try {
        const scanObj = `addr(${raw})`;
        const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
        const totalBTC = result && typeof result.total_amount === 'number' ? result.total_amount : 0;
        const totalSats = Math.round(totalBTC * 100000000);
        const unspents = (result && Array.isArray(result.unspents)) ? result.unspents : [];
        const fundedTxoSum = unspents.reduce((s, u) => s + (u.amount || 0), 0);
        const fundedTxoSats = Math.round(fundedTxoSum * 100000000);

        const recentTxids = [...new Set(unspents.map(u => u.txid).filter(Boolean))].slice(0, 25);
        const recentTxs = await Promise.all(recentTxids.map(async (txid) => {
          try {
            const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
            return tx ? { txid: tx.txid || txid, status: { confirmed: (tx.confirmations || 0) > 0 } } : null;
          } catch (_) {
            return { txid, status: { confirmed: false } };
          }
        }));

        return res.json({
          address: raw,
          network: bitcoin.network || 'regtest',
          chain_stats: {
            funded_txo_sum: fundedTxoSats,
            funded_txo_count: unspents.length,
            spent_txo_sum: 0,
            spent_txo_count: 0,
            tx_count: recentTxids.length
          },
          mempool_stats: {
            funded_txo_sum: 0,
            funded_txo_count: 0,
            spent_txo_sum: 0,
            spent_txo_count: 0,
            tx_count: 0
          },
          balance: totalBTC,
          balanceSats: totalSats,
          unspents,
          recent_txs: recentTxs.filter(Boolean)
        });
      } catch (err) {
        if (this.settings.debug) console.error('[HUB] address info:', err && err.message);
        return res.status(500).json({
          status: 'error',
          message: 'Failed to fetch address info. Ensure txindex is enabled.',
          details: err && err.message ? err.message : String(err)
        });
      }
    });
  }

  /**
   * Look up balance for a single address. Server does not hold keys; uses scantxoutset.
   * Requires txindex. Works for any on-chain address.
   */
  _handleBitcoinAddressBalanceRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const address = (req.params && req.params.address) || (req.query && req.query.address) || '';
      const raw = String(address || '').trim();
      if (!raw) return res.status(400).json({ status: 'error', message: 'Address is required.' });

      try {
        const scanObj = `addr(${raw})`;
        const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
        const totalBTC = result && typeof result.total_amount === 'number' ? result.total_amount : 0;
        const totalSats = Math.round(totalBTC * 100000000);

        return res.json({
          address: raw,
          network: bitcoin.network || 'regtest',
          balanceSats: totalSats,
          confirmedSats: totalSats,
          unconfirmedSats: 0,
          balance: totalBTC,
          unspents: (result && Array.isArray(result.unspents)) ? result.unspents : [],
          keysHeldByServer: false
        });
      } catch (err) {
        if (this.settings.debug) console.error('[HUB] scantxoutset for address:', err && err.message);
        return res.status(500).json({
          status: 'error',
          message: 'Failed to fetch address balance. Ensure txindex is enabled.',
          details: err && err.message ? err.message : String(err)
        });
      }
    });
  }

  _handleBitcoinWalletUtxosRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const walletId = (req.params && req.params.walletId) || (req.query && req.query.walletId) || bitcoin.walletName;
      const xpub = this._bitcoinXpubFromRequest(req);
      const isHubWallet = walletId && String(walletId) === String(bitcoin.walletName);
      const isClientWallet = !isHubWallet && xpub;

      if (isClientWallet) {
        if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
        try {
          const body = await this._bitcoinXpubWatchUtxosPayload(bitcoin, xpub, this._bitcoinStandardXpubFromRequest(req));
          return res.json({ ...body, walletId });
        } catch (err) {
          if (this.settings.debug) console.error('[HUB] scantxoutset for client wallet UTXOs:', err && err.message);
          return res.status(500).json({
            status: 'error',
            message: 'Failed to list UTXOs for xpub. Ensure txindex is enabled.',
            details: err && err.message ? err.message : String(err)
          });
        }
      }

      if (!isHubWallet && !xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub required for non-Hub wallet UTXOs. The Hub does not hold your keys; pass ?xpub= for watch-only scan.'
        });
      }

      if (!this._requireAdminTokenForHubWalletHttp(req, res)) return;

      const utxos = await bitcoin._listUnspent();
      return res.json({
        walletId: String(walletId || bitcoin.walletName),
        network: bitcoin.network,
        utxos: Array.isArray(utxos) ? utxos : []
      });
    });
  }

  /**
   * List transactions for a wallet. For client wallet (xpub), uses scantxoutset to find
   * UTXOs, extracts txids, fetches full tx data. Returns receive transactions (txs that
   * created our UTXOs). Requires txindex for getrawtransaction.
   */
  _handleBitcoinWalletTransactionsRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const walletId = (req.params && req.params.walletId) || (req.query && req.query.walletId) || bitcoin.walletName;
      const xpub = this._bitcoinXpubFromRequest(req);
      const isHubWallet = walletId && String(walletId) === String(bitcoin.walletName);
      const isClientWallet = !isHubWallet && xpub;
      const limit = Math.max(1, Math.min(100, Number(this._bitcoinXpubBodyOrQuery(req, 'limit') || 50)));

      if (isClientWallet) {
        if (!this._authorizeBitcoinXpubQueryHttp(req, res)) return;
        try {
          const addressesParam = this._bitcoinXpubAddressesFromRequest(req);
          const body = await this._bitcoinXpubWatchTransactionsPayload(bitcoin, xpub, addressesParam, limit, this._bitcoinStandardXpubFromRequest(req));
          return res.json({ ...body, walletId });
        } catch (err) {
          if (this.settings.debug) console.error('[HUB] wallet transactions for xpub:', err && err.message);
          return res.status(500).json({
            status: 'error',
            message: 'Failed to fetch wallet transactions. Ensure txindex is enabled.',
            details: err && err.message ? err.message : String(err)
          });
        }
      }

      if (!isHubWallet && !xpub) {
        return res.status(400).json({
          status: 'error',
          message: 'xpub required for non-Hub wallet. Provide ?xpub=... for watch-only transaction list.'
        });
      }

      if (!this._requireAdminTokenForHubWalletHttp(req, res)) return;

      const listTx = await bitcoin._makeRPCRequest('listtransactions', ['*', 100]).catch(() => []);
      const txids = [...new Set((listTx || []).map((t) => t.txid).filter(Boolean))].slice(0, limit);
      const transactions = await Promise.all(txids.map(async (txid) => {
        try {
          const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
          return {
            txid,
            confirmations: tx.confirmations != null ? tx.confirmations : 0,
            blockhash: tx.blockhash || null,
            blocktime: tx.blocktime || null,
            time: tx.time || tx.blocktime || null,
            value: Array.isArray(tx.vout) ? tx.vout.reduce((acc, v) => acc + Number(v.value || 0), 0) : 0,
            vin: tx.vin || [],
            vout: tx.vout || []
          };
        } catch (e) {
          return null;
        }
      }));

      return res.json({
        walletId,
        network: bitcoin.network,
        transactions: this._decorateTransactionsWithFabricLabels(transactions.filter(Boolean))
      });
    });
  }

  _handleBitcoinWalletSendRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const body = req.body || {};
      const rpcToken = body.adminToken || body.token;
      if (!this.setup || typeof this.setup.verifyAdminToken !== 'function' || !this.setup.verifyAdminToken(rpcToken)) {
        return res.status(403).json({
          status: 'error',
          message: 'Admin token required to spend from the Hub wallet (same as sendpayment RPC).'
        });
      }

      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      // `to` may be a BIP21 URI; with pj= and internal Payjoin on, the payment goes through Payjoin.
      const dest = this._paymentDestination(body);
      const to = dest.address;
      const amountSats = Number(body.amountSats || dest.amountSats || 0);
      const amountBTC = Number((amountSats / 100000000).toFixed(8));
      const memo = String(body.memo || '');

      if (!to) return res.status(400).json({ status: 'error', message: 'Destination address is required.' });
      if (!Number.isFinite(amountSats) || amountSats <= 0) {
        return res.status(400).json({ status: 'error', message: 'amountSats must be a positive integer.' });
      }

      if (dest.bip21) {
        let send;
        try {
          send = await this._maybePayjoinSend(body, amountSats);
        } catch (err) {
          return res.status(400).json({ status: 'error', message: err && err.message ? err.message : String(err), payjoin: err && err.payjoinSend });
        }
        if (send) {
          return res.json({
            walletId: String((req.params && req.params.walletId) || body.walletId || bitcoin.walletName),
            network: bitcoin.network,
            payment: { txid: send.txid, destination: send.address, amountSats: send.amountSats, amountBTC, payjoin: true, payjoinSendId: send.id }
          });
        }
      }

      // Regtest / signet have no fee estimates: send with an explicit fee_rate there,
      // and whenever the caller names one.
      const network = String(bitcoin.network || '').toLowerCase();
      const hasFeeRate = body.feeRateSatVb != null && String(body.feeRateSatVb).trim() !== '';
      let feeRateSatVb = null;
      if (hasFeeRate || network !== 'mainnet') {
        feeRateSatVb = hasFeeRate ? Number(body.feeRateSatVb) : 2;
        if (!(feeRateSatVb > 0) || feeRateSatVb > 1000) {
          return res.status(400).json({ status: 'error', message: 'feeRateSatVb must be above 0 and at most 1000.' });
        }
      }

      let txid;
      try {
        if (feeRateSatVb != null) {
          txid = await this._hubWalletSend({ address: to, amountSats: Math.round(amountSats), feeRateSatVb, label: 'bridge_payment', meta: { memo: memo || undefined } });
        } else {
          txid = await bitcoin._processSpendMessage({ destination: to, amount: amountBTC, comment: memo });
          await this._broadcastWalletTx(bitcoin, txid);
        }
      } catch (err) {
        return res.status(400).json({ status: 'error', message: err && err.message ? err.message : String(err) });
      }

      try {
        if (txid && feeRateSatVb == null) this._mergePersistedTxLabel(String(txid), 'bridge_payment', { destination: to, memo: memo || undefined });
      } catch (_) {}

      const walletId = String((req.params && req.params.walletId) || body.walletId || bitcoin.walletName);
      return res.json({
        walletId,
        network: bitcoin.network,
        payment: {
          txid,
          destination: to,
          amountSats: Math.round(amountSats),
          amountBTC,
          feeRateSatVb
        }
      });
    });
  }

  _handleBitcoinFaucetRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      try {
        const body = req.body || {};
        const token = SetupService.extractBearerToken(req) ||
          String(body.adminToken || body.token || '').trim();
        const isAdmin = !!(token && this.setup && typeof this.setup.verifyAdminToken === 'function' &&
          this.setup.verifyAdminToken(token));

        const bitcoin = this._getBitcoinService();
        if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });
        if (bitcoin.network !== 'regtest') {
          return res.status(400).json({ status: 'error', message: 'Faucet is only available on regtest.' });
        }

        if (!isAdmin) {
          if (!this._faucetLimiter) {
            this._faucetLimiter = bitcoinFaucetCapability.createFaucetLimiter();
          }
          const who = String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
          const refusal = this._faucetLimiter.take(who);
          if (refusal) return res.status(429).json({ status: 'error', message: refusal });
        }

        const FAUCET_MAX_SATS = bitcoinFaucetCapability.FAUCET_MAX_SATS;
        const to = String(body.address || body.to || '').trim();
        let amountSats = Number(body.amountSats || bitcoinFaucetCapability.FAUCET_DEFAULT_SATS);
        if (!Number.isFinite(amountSats) || amountSats <= 0) amountSats = 10000;
        amountSats = Math.min(Math.round(amountSats), FAUCET_MAX_SATS);
        const amountBTC = Number((amountSats / 100000000).toFixed(8));

        if (!to) return res.status(400).json({ status: 'error', message: 'Destination address is required.' });

        const valid = bitcoin.validateAddress && typeof bitcoin.validateAddress === 'function'
          ? bitcoin.validateAddress(to)
          : true;
        if (!valid) {
          const net = (bitcoin.network || '').toLowerCase();
          let hint = 'Use a valid regtest address (e.g. bcrt1...).';
          const addr = String(to).toLowerCase();
          if (net === 'regtest' && (addr.startsWith('bc1') && !addr.startsWith('bcrt1'))) {
            hint = 'You entered a mainnet address (bc1...). For regtest, use a bcrt1... address instead.';
          } else if (net === 'testnet' && addr.startsWith('bc1') && !addr.startsWith('tb1')) {
            hint = 'You entered a mainnet address (bc1...). For testnet, use a tb1... address instead.';
          } else if (net === 'mainnet' && (addr.startsWith('bcrt1') || addr.startsWith('tb1'))) {
            hint = 'You entered a regtest/testnet address. For mainnet, use a bc1... address.';
          }
          return res.status(400).json({ status: 'error', message: `Invalid Bitcoin address for this network. ${hint}` });
        }

        // Regtest/playnet often has no smart-fee data (estimatesmartfee empty). Fabric's
        // _processSpendMessage uses conf_target=1 + "conservative", which then fails coin
        // selection with a misleading [-6] Insufficient funds. Use explicit fee_rate instead.
        await bitcoin._loadWallet(bitcoin.walletName);
        const txid = await bitcoin._makeWalletRequest('sendtoaddress', [
          to,
          amountBTC,
          'faucet',
          'faucet',
          false,
          true,
          null,
          'unset',
          false,
          1
        ], bitcoin.walletName);

        try {
          if (txid) this._mergePersistedTxLabel(String(txid), 'faucet_payment', { destination: to });
        } catch (_) {}
        await this._broadcastWalletTx(bitcoin, txid);

        return res.json({
          status: 'success',
          network: bitcoin.network,
          source: 'beacon',
          faucet: {
            txid,
            destination: to,
            amountSats,
            amountBTC
          }
        });
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        return res.status(500).json({ status: 'error', error: message, message });
      }
    });
  }

  _handleBitcoinPaymentsListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const bitcoin = this._getBitcoinService();
      if (!bitcoin) return res.status(503).json({ status: 'error', message: 'Bitcoin service unavailable' });

      const limit = Math.max(1, Math.min(100, Number(req.query.limit || 25)));
      const token = this._extractOptionalAdminTokenFromRequest(req);
      const isAdmin = this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(token);

      if (isAdmin) {
        const verbose = await bitcoin._makeRPCRequest('getrawmempool', [true]).catch(() => ({}));
        const txids = Object.keys(verbose || {})
          .sort((a, b) => Number((verbose[b] && verbose[b].time) || 0) - Number((verbose[a] && verbose[a].time) || 0))
          .slice(0, limit);

        const payments = await Promise.all(txids.map(async (txid) => {
          try {
            const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
            return {
              txid,
              time: (verbose[txid] && verbose[txid].time) || tx.time || null,
              fee: verbose[txid] && verbose[txid].fee != null ? verbose[txid].fee : null,
              vsize: verbose[txid] && verbose[txid].vsize != null ? verbose[txid].vsize : null,
              value: Array.isArray(tx.vout) ? tx.vout.reduce((acc, v) => acc + Number(v.value || 0), 0) : null
            };
          } catch (e) {
            return null;
          }
        }));

        return res.json(payments.filter(Boolean));
      }

      const addressesParam = this._bitcoinXpubAddressesFromRequest(req);
      const watchAddrs = new Set(addressesParam.split(',').map((a) => String(a).trim()).filter(Boolean));
      const filtered = await this._filterMempoolPaymentSummariesForAddresses(bitcoin, watchAddrs, limit);
      return res.json(filtered);
    });
  }

  _handlePayjoinStatusRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) {
        return res.status(503).json({
          available: false,
          status: 'UNAVAILABLE',
          service: 'payjoin',
          message: 'Payjoin service is disabled on this Hub node.'
        });
      }

      // Recent sessions (addresses, amounts) only for the operator.
      const capabilities = payjoin.getCapabilities({ operator: this._httpCallerIsOperator(req) });
      this._state.content.services.payjoin = {
        available: !!capabilities.available,
        sessions: Number(capabilities.counts && capabilities.counts.sessions ? capabilities.counts.sessions : 0)
      };
      return res.json(capabilities);
    });
  }

  _handlePeeringServiceRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const peering = this._getPeeringService();
      if (!peering) {
        return res.status(503).json({
          available: false,
          service: 'peering',
          message: 'Peering service is disabled on this Hub node.'
        });
      }
      const capabilities = peering.getCapabilities();
      if (this._state && this._state.content && this._state.content.services) {
        this._state.content.services.peering = {
          available: !!capabilities.available,
          kind: capabilities.kind || null
        };
      }
      return res.json(capabilities);
    });
  }

  _handlePeeringAttestationRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const peering = this._getPeeringService();
      if (!peering) {
        return res.status(503).json({ status: 'error', message: 'Peering service is disabled on this Hub node.' });
      }
      try {
        return res.json(peering.buildOracleAttestation());
      } catch (e) {
        return res.status(503).json({
          status: 'error',
          message: e && e.message ? e.message : 'Unable to build attestation'
        });
      }
    });
  }

  _getMarketService () {
    if (!this.market) return null;
    if (this.settings && this.settings.market && this.settings.market.enable === false) return null;
    return this.market;
  }

  _getCoinjoinService () {
    if (!this.coinjoin || (this.settings.coinjoin && this.settings.coinjoin.enable === false)) return null;
    return this.coinjoin;
  }

  /**
   * Put a coinjoin `CONTRACT_MESSAGE` on the Fabric mesh. Sealed round
   * messages go out under a throwaway key so the wire signature does not
   * name this Hub (the round key inside authenticates them).
   * @param {Object} body `Coinjoin.toContractMessage` output
   * @param {Object} [opts] `{ anonymous }`
   * @returns {Message|null}
   */
  _publishCoinjoinMessage (body, opts = {}) {
    const key = opts.anonymous ? new Key({ private: crypto.randomBytes(32).toString('hex') }) : this._fabricKey;
    return this._publishContractMessage(body, key, 'COINJOIN');
  }

  /**
   * Sign a `CONTRACT_MESSAGE` and flood it to every connected Fabric peer.
   * @param {Object} body JSON body (needs `contract`)
   * @param {Object} key signing `Key`
   * @param {string} [tag] log tag
   * @returns {Message|null} the signed frame, or null when it was not sent
   * @private
   */
  _publishContractMessage (body, key, tag = 'CONTRACT') {
    if (!this.agent || typeof this.agent.relayFrom !== 'function') return null;
    if (!key || !key.private) return null;
    try {
      const msg = Message.fromLegacyBody('CONTRACT_MESSAGE', body);
      msg.signWithKey(key);
      // Peer#relayFrom writes synchronously and returns nothing.
      this.agent.relayFrom('_hub', msg);
      return msg;
    } catch (err) {
      console.warn(`[HUB:${tag}] publish failed:`, err && err.message ? err.message : err);
      return null;
    }
  }

  /** @private */
  async _federationCall (params, fn) {
    const req = (params && typeof params === 'object') ? params : {};
    if (!this._verifyOperatorAdminToken(req.adminToken || req.token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    if (!this.federations) return { status: 'error', message: 'Federations are disabled on this Hub node.' };
    try {
      return Object.assign({ status: 'success' }, await fn(this.federations, req));
    } catch (err) {
      return { status: 'error', message: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * Fetch another Hub's federation (cosigner) key from its signed peering attestation.
   * @param {string} url Hub origin (http/https)
   * @returns {Promise<{ pubkey: string, identityPubkey: string, url: string, alias: (string|null), fabricPeerId: (string|null) }>}
   * @private
   */
  async _resolveHubIdentity (url) {
    let origin;
    try {
      const u = new URL(String(url || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
      origin = u.origin;
    } catch (_) {
      throw new Error('url must be an http(s) Hub origin');
    }
    const res = await fetch(`${origin}/services/peering/attestation`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) throw new Error(`${origin} answered ${res.status}`);
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 65536) {
        try { await reader.cancel(); } catch (_) {}
        throw new Error('attestation is too large');
      }
      chunks.push(Buffer.from(value));
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (_) {
      throw new Error(`${origin} did not return an attestation (is it a Hub?)`);
    }
    const checked = PeeringService.verifyHubAttestation(body);
    if (!checked.ok) throw new Error(`${origin}: ${checked.error}`);
    const claim = checked.claim || {};
    const federationPubkey = String(claim.federationPubkey || '').trim().toLowerCase();
    if (!/^0[23][0-9a-f]{64}$/.test(federationPubkey)) {
      throw new Error(`${origin} does not publish a federation key (Federations are off there, or it runs an older Hub). Add it by key instead.`);
    }
    const alias = claim.hub && claim.hub.alias ? String(claim.hub.alias).slice(0, 80) : null;
    return {
      pubkey: federationPubkey,
      identityPubkey: checked.pubkey,
      url: origin,
      alias,
      fabricPeerId: claim.fabricPeerId || null
    };
  }

  /**
   * Hub wallet balance and a receive address (reused until it receives funds).
   * @returns {Promise<Object>}
   * @private
   */
  async _hubWalletSummary () {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeWalletRequest !== 'function') throw new Error('Bitcoin service unavailable');
    await bitcoin._loadWallet(bitcoin.walletName);
    const wallet = (method, params = []) => bitcoin._makeWalletRequest(method, params, bitcoin.walletName);
    const label = 'hub-receive';
    let address = null;
    try {
      const byLabel = await wallet('getaddressesbylabel', [label]);
      for (const candidate of Object.keys(byLabel || {})) {
        const received = await wallet('getreceivedbyaddress', [candidate, 0]);
        if (Number(received) === 0) {
          address = candidate;
          break;
        }
      }
    } catch (_) { /* no address under the label yet */ }
    if (!address) address = await wallet('getnewaddress', [label, 'bech32']);
    const balances = await wallet('getbalances');
    const mine = (balances && balances.mine) || {};
    const toSats = (btc) => Math.round(Number(btc || 0) * 1e8);
    return {
      network: bitcoin.network,
      walletName: bitcoin.walletName,
      address,
      trustedSats: toSats(mine.trusted),
      pendingSats: toSats(mine.untrusted_pending),
      immatureSats: toSats(mine.immature)
    };
  }

  /**
   * Send from the Hub wallet with an explicit fee rate (regtest and signet have no fee estimates).
   * @param {Object} opts
   * @param {string} opts.address
   * @param {number} opts.amountSats
   * @param {number} opts.feeRateSatVb
   * @param {string} [opts.label] Fabric tx label
   * @returns {Promise<string>} txid
   * @private
   */
  async _hubWalletSend (opts = {}) {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || typeof bitcoin._makeWalletRequest !== 'function') throw new Error('Bitcoin service unavailable');
    const amountSats = Number(opts.amountSats);
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) throw new Error('amountSats must be a positive integer');
    const feeRate = Number(opts.feeRateSatVb);
    if (!(feeRate > 0)) throw new Error('feeRateSatVb must be positive');
    if (opts.bip21) {
      const send = await this._maybePayjoinSend({ bip21: opts.bip21, feeRateSatVb: feeRate }, amountSats);
      if (send) return send.txid;
    }
    await bitcoin._loadWallet(bitcoin.walletName);
    // sendtoaddress address amount comment comment_to subtractfee replaceable conf_target estimate_mode avoid_reuse fee_rate
    const txid = await bitcoin._makeWalletRequest('sendtoaddress', [
      String(opts.address),
      Number((amountSats / 100000000).toFixed(8)),
      opts.label || '',
      '',
      false,
      true,
      null,
      'unset',
      false,
      feeRate
    ], bitcoin.walletName);
    if (txid && typeof txid === 'object' && txid.error) throw new Error(txid.error.message || String(txid.error));
    try {
      if (txid && opts.label) this._mergePersistedTxLabel(String(txid), opts.label, { destination: String(opts.address), ...(opts.meta || {}) });
    } catch (_) {}
    await this._broadcastWalletTx(bitcoin, txid);
    return txid;
  }

  /**
   * Submit a Hub wallet transaction to the mempool. A node running with
   * `-walletbroadcast=0` (Core's default under `-blocksonly`) only records it in the wallet.
   * @param {Object} bitcoin Bitcoin service
   * @param {string} txid
   * @returns {Promise<void>}
   * @private
   */
  async _broadcastWalletTx (bitcoin, txid) {
    if (!txid || typeof txid !== 'string') return;
    const tx = await bitcoin._makeWalletRequest('gettransaction', [txid], bitcoin.walletName);
    if (!tx || !tx.hex || Number(tx.confirmations) !== 0) return;
    try {
      await bitcoin._makeRPCRequest('sendrawtransaction', [tx.hex]);
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      if (/already in (the )?(mempool|block ?chain|utxo set)|txn-already-known|txn-already-in-mempool/i.test(message)) return;
      throw new Error(`Transaction ${txid} is in the Hub wallet but was not broadcast: ${message}`);
    }
  }

  /** @private */
  async _coinjoinCall (params, fn, opts = {}) {
    const req = (params && typeof params === 'object') ? params : {};
    if (opts.admin && !this._verifyOperatorAdminToken(req.adminToken || req.token)) {
      return { status: 'error', message: 'adminToken required' };
    }
    const coinjoin = this._getCoinjoinService();
    if (!coinjoin) return { status: 'error', message: 'Coinjoin service is disabled on this Hub node.' };
    try {
      return Object.assign({ status: 'success' }, await fn(coinjoin, req));
    } catch (err) {
      return { status: 'error', message: err && err.message ? err.message : String(err) };
    }
  }

  /**
   * Coinjoin HTTP handler: admin check (when asked), JSON-or-shell, errors as 4xx.
   * @private
   */
  _coinjoinRoute (fn, opts = {}) {
    return (req, res) => {
      const run = async () => {
        if (opts.admin && !this._verifyOperatorAdminToken(SetupService.extractBearerToken(req))) {
          return res.status(401).json({ status: 'error', message: 'Admin token required.' });
        }
        const coinjoin = this._getCoinjoinService();
        if (!coinjoin) return res.status(503).json({ available: false, service: 'coinjoin', message: 'Coinjoin service is disabled on this Hub node.' });
        try {
          const out = await fn(coinjoin, req);
          if (out == null) return res.status(404).json({ status: 'error', message: 'Not found.' });
          return res.json(out);
        } catch (err) {
          const message = err && err.message ? err.message : String(err);
          return res.status(/^no fidelity bond/.test(message) ? 404 : 400).json({ status: 'error', message });
        }
      };
      if (String(req.method || 'GET').toUpperCase() === 'GET') return this.http.jsonOrShell(req, res, run);
      return run();
    };
  }

  /**
   * Public named-federation route, rate limited per client address.
   * @param {Function} fn `(federations, req) => result`
   * @param {Object} [opts] `{ limit }` requests per minute per address
   * @returns {Function}
   * @private
   */
  /**
   * `GET /services/federations/messages`: frames for the member whose key
   * signed the `X-Fabric-Mailbox` proof (a core `DELEGATION_MAILBOX_FETCH`,
   * which names the pubkey and `since`, one of this Hub's pinned origins, and
   * purpose `federation-mailbox`; each nonce works once). A bare `?pubkey=`
   * is refused, so nobody can list another member's federations.
   * @param {Object} federations
   * @param {Object} req
   * @returns {Object}
   */
  _readFederationMailbox (federations, req) {
    const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
    const proof = String((req.headers && req.headers['x-fabric-mailbox']) || '').trim();
    if (!proof) throw fail(401, 'X-Fabric-Mailbox required: a DELEGATION_MAILBOX_FETCH signed by the member key');
    const purpose = 'federation-mailbox';
    const read = delegationFrames.readMailboxFetch(proof, { origin: hubPinnedOrigins(this), purpose, now: Date.now() });
    if (!read.ok) throw fail(401, read.error);
    if (!read.origin || read.purpose !== purpose) throw fail(401, 'mailbox proof is not bound to this Hub');
    if (!this._federationMailboxNonces) this._federationMailboxNonces = new Map();
    const spent = this._federationMailboxNonces;
    const now = Date.now();
    for (const [nonce, expiresAt] of spent) if (expiresAt <= now) spent.delete(nonce);
    if (spent.has(read.nonce)) throw fail(409, 'mailbox proof already used');
    if (spent.size >= 100000) throw fail(503, 'too many mailbox reads in flight; retry shortly');
    spent.set(read.nonce, read.expiresAt);
    const q = req.query || {};
    return Object.assign({ type: 'FederationMessages' }, federations.framesFor(read.pubkey, { since: read.since, limit: q.limit }));
  }

  /**
   * Who is reading a federation page: the operator (admin token) sees every
   * federation; a Passport session that disclosed its cosigner key is a member
   * and sees the federations that list that key; any other session is
   * `signedIn`, and a request without one is `anonymous`. Neither sees any.
   * @param {Object} req
   * @returns {Promise<{ role: string, key: (string|null) }>}
   */
  async _federationViewer (req) {
    if (this._httpCallerIsOperator(req)) return { role: 'operator', key: null };
    const session = await hubRequestSession(this, req).catch(() => null);
    if (!session) return { role: 'anonymous', key: null };
    const cosigner = session.session && session.session.cosigner && session.session.cosigner.pubkey;
    const key = cosigner ? pubkeyXOnly(cosigner) : null;
    return key ? { role: 'member', key } : { role: 'signedIn', key: null };
  }

  _federationRoute (fn, opts = {}) {
    const limit = Number(opts.limit) || 30;
    const hits = new Map();
    return (req, res) => {
      const run = async () => {
        const federations = this.federations && !(this.settings.namedFederations && this.settings.namedFederations.enable === false)
          ? this.federations
          : null;
        if (!federations) return res.status(503).json({ available: false, service: 'federations', message: 'Federations are disabled on this Hub node.' });
        const now = Date.now();
        const who = String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
        const seen = hits.get(who);
        if (!seen || now - seen.since > 60000) {
          hits.set(who, { since: now, count: 1 });
          if (hits.size > 10000) hits.delete(hits.keys().next().value);
        } else if (++seen.count > limit) {
          return res.status(429).json({ status: 'error', message: 'Too many requests; try again in a minute.' });
        }
        try {
          return res.json(await fn(federations, req));
        } catch (err) {
          const message = err && err.message ? err.message : String(err);
          const status = err && Number.isInteger(err.statusCode) ? err.statusCode : (/^unknown federation/.test(message) ? 404 : 400);
          return res.status(status).json({ status: 'error', message });
        }
      };
      if (String(req.method || 'GET').toUpperCase() === 'GET') return this.http.jsonOrShell(req, res, run);
      return run();
    };
  }

  _handleMarketServiceRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) {
        return res.status(503).json({ available: false, service: 'market', message: 'Market service is disabled on this Hub node.' });
      }
      return res.json(market.getCapabilities());
    });
  }

  _handleBlockRelayRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => res.json(this._getBlockRelay().getStatus()));
  }

  _handleMarketProvidersRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      return res.json({ type: 'MarketProviders', providers: market.listProviders() });
    });
  }

  _handleMarketChunksRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      const q = req.query || {};
      const filter = {};
      if (q.merkleRootHex) filter.merkleRootHex = String(q.merkleRootHex);
      if (q.documentId) filter.documentId = String(q.documentId);
      return res.json({ type: 'MarketChunkIndex', filter, chunks: market.chunkIndex(filter) });
    });
  }

  _handleMarketAgentRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to read the market budget.' });
      return res.json(market.agentStatus());
    });
  }

  /** Admin token (Bearer or body) gate shared by the agent write routes. */
  _marketAgentAdminOk (req) {
    const header = String((req.headers && req.headers.authorization) || '');
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    const token = bearer || (req.body && (req.body.adminToken || req.body.token)) || '';
    return !!(this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(token));
  }

  _handleMarketAgentConfigureRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to change the market budget.' });
      try {
        return res.json(market.agentConfigure(req.body || {}));
      } catch (e) {
        return res.status(400).json({ error: e && e.message ? e.message : String(e) });
      }
    });
  }

  _handleMarketAgentWantRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to register wants.' });
      try {
        return res.status(201).json({ type: 'MarketWant', want: market.agentWant(req.body || {}) });
      } catch (e) {
        return res.status(400).json({ error: e && e.message ? e.message : String(e) });
      }
    });
  }

  /**
   * Point the Bitcoin service's watchtower at this Hub's operator key and
   * at Fabric peers already registered here. A WebRTC peer id is not a key.
   * @returns {object|null}
   * @private
   */
  _wireWatchtower () {
    const tower = this.bitcoin && this.bitcoin.watchtower;
    if (!tower) return null;
    if (this._fabricKey && this._fabricKey.private) {
      const { xOnlyPubkeyHex } = require('@fabric/core/types/witness');
      tower.localPubkey = xOnlyPubkeyHex(this._fabricKey.private);
    }
    tower._admit = (pubkey) => this._watchtowerPeerRegistered(pubkey);
    return tower;
  }

  /**
   * @param {string} pubkey x-only or compressed
   * @returns {boolean}
   * @private
   */
  _watchtowerPeerRegistered (pubkey) {
    const agent = this.agent;
    const rows = [];
    try {
      if (agent && agent.peers) rows.push(...Object.values(agent.peers));
      if (agent && Array.isArray(agent.knownPeers)) rows.push(...agent.knownPeers);
    } catch (_) { return false; }
    return rows.some((rec) => {
      if (!rec || typeof rec !== 'object') return false;
      const pk = rec.publicKey || rec.pubkey || rec.id;
      return pk && Key.pubkeysMatch(pk, pubkey);
    });
  }

  /**
   * Restore filings saved under `fabric/watchtower.json`.
   * @private
   */
  _loadWatchtower () {
    const tower = this._wireWatchtower();
    if (!tower || !this.fs || typeof this.fs.readFile !== 'function') return;
    try {
      const raw = this.fs.readFile('fabric/watchtower.json');
      if (!raw) return;
      const data = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
      tower.import(data);
    } catch (e) {
      console.warn('[HUB:WATCHTOWER] restore failed:', e && e.message ? e.message : e);
    }
  }

  /**
   * @private
   */
  _persistWatchtower () {
    const tower = this.bitcoin && this.bitcoin.watchtower;
    if (!tower || !this.fs || typeof this.fs.publish !== 'function') return;
    Promise.resolve(this.fs.publish('fabric/watchtower.json', tower.export())).catch((e) => {
      console.warn('[HUB:WATCHTOWER] persist failed:', e && e.message ? e.message : e);
    });
  }

  /**
   * Keep a client's justice filing when that client is already registered.
   * @param {object} appointment
   * @returns {object|null}
   * @private
   */
  _acceptWatchtowerAppointment (appointment) {
    const tower = this._wireWatchtower();
    if (!tower || !appointment) return null;
    try {
      const filed = tower.file(appointment);
      this._persistWatchtower();
      return filed;
    } catch (e) {
      if (!e || e.code !== 'UNREGISTERED') console.warn('[HUB:WATCHTOWER]', e && e.message ? e.message : e);
      return null;
    }
  }

  /**
   * `POST /services/watchtower/appointments`. A current Passport session may
   * file for its own key. A registered Fabric peer may file for its own key
   * without a session. Anyone else is refused.
   * @param {object} req
   * @param {object} res
   */
  _handleWatchtowerAppointmentRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const tower = this._wireWatchtower();
      if (!tower) return res.status(503).json({ error: 'watchtower unavailable' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const appointment = body.type === Watchtower.TYPE ? body : body.appointment;
      if (!appointment) return res.status(400).json({ error: 'WatchtowerAppointment required' });
      let sessionPubkey = null;
      try {
        const session = await hubRequestSession(this, req);
        if (session) sessionPubkey = session.pubkey;
      } catch (_) { sessionPubkey = null; }
      try {
        const filed = tower.file(appointment, { sessionPubkey });
        this._persistWatchtower();
        return res.status(201).json({ type: 'WatchtowerAppointmentAccepted', hint: filed.hint, client: filed.client });
      } catch (e) {
        const status = e && e.code === 'UNREGISTERED' ? 403 : 400;
        return res.status(status).json({ error: e && e.message ? e.message : String(e) });
      }
    });
  }

  _handleMarketChannelsRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to read payment channels.' });
      return res.json(market.channelsStatus());
    });
  }

  _handleMarketChannelOpenRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const market = this._getMarketService();
      if (!market) return res.status(503).json({ available: false, service: 'market' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to open channels.' });
      try {
        return res.status(201).json(Object.assign({ type: 'ChannelOpened' }, market.channelOpen(req.body || {})));
      } catch (e) {
        return res.status(400).json({ error: e && e.message ? e.message : String(e) });
      }
    });
  }

  _handleChallengeServiceRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) {
        return res.status(503).json({
          available: false,
          service: 'challenge',
          message: 'Challenge service is disabled on this Hub node.'
        });
      }
      const caps = challenge.getCapabilities();
      const body = {
        ...caps,
        challenges: challenge.list(),
        issued: challenge.listIssued(),
        commitments: challenge.listCommitments().length,
        proofs: challenge.listProofs().length
      };
      if (this._state && this._state.content && this._state.content.services) {
        this._state.content.services.challenge = {
          available: !!caps.available,
          count: Number(caps.count) || 0
        };
      }
      return res.json(body);
    });
  }

  _handleChallengeIssueRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) return res.status(503).json({ available: false, service: 'challenge' });
      if (!this._marketAgentAdminOk(req)) return res.status(403).json({ error: 'Admin token required to issue availability challenges.' });
      try {
        const body = req.body || {};
        const issued = challenge.issue({
          merkleRootHex: body.merkleRootHex,
          blobHashes: Array.isArray(body.blobHashes) ? body.blobHashes : undefined,
          blobTotal: body.blobTotal,
          providerPubkey: body.providerPubkey,
          contractId: body.contractId || null,
          epoch: body.epoch,
          deadlineHeight: body.deadlineHeight,
          deposit: body.deposit && body.deposit.txid ? { txid: body.deposit.txid, vout: Number(body.deposit.vout) || 0 } : undefined,
          penaltyAddress: body.penaltyAddress || undefined,
          minPenaltySats: body.minPenaltySats != null ? Number(body.minPenaltySats) : undefined
        });
        return res.status(201).json({ type: 'AvailabilityChallenge', data: issued });
      } catch (e) {
        return res.status(400).json({ error: e && e.message ? e.message : String(e) });
      }
    });
  }

  _handleChallengeIssuedRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) return res.status(503).json({ available: false, service: 'challenge' });
      const row = challenge.getIssued(req.params && req.params.hash);
      if (!row) return res.status(404).json({ error: 'unknown challenge' });
      // The epoch reveal is for the provider that passed; never list it publicly.
      const copy = Object.assign({}, row);
      delete copy.reveal;
      return res.json({ type: 'AvailabilityChallengeRecord', data: copy });
    });
  }

  _handleChallengeCommitRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) return res.status(503).json({ available: false, service: 'challenge' });
      const out = challenge.commit(req.body || {});
      if (!out.ok) return res.status(400).json({ error: out.error });
      if (!out.duplicate) await challenge._persist();
      return res.status(201).json({ type: 'AvailabilityCommitment', data: out });
    });
  }

  _handleChallengeRespondRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) return res.status(503).json({ available: false, service: 'challenge' });
      const out = challenge.respond(req.body || {});
      if (!out.refused && !out.duplicate && out.reason !== 'unknown challenge') await challenge._persist();
      return res.status(out.ok ? 200 : 422).json({ type: 'AvailabilityVerdict', data: out });
    });
  }

  _handleChallengeProofsRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const challenge = this._getChallengeService();
      if (!challenge) return res.status(503).json({ available: false, service: 'challenge' });
      if (req.method === 'POST') {
        const body = req.body || {};
        const out = challenge.recordProof(body, await challenge.chainViewFor(body));
        return res.status(out.ok ? 201 : 422).json({ type: 'FraudProofRecord', data: out });
      }
      return res.json({ type: 'FraudProofList', data: challenge.listProofs() });
    });
  }

  _handlePayjoinDepositRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });

      const bitcoin = this._getBitcoinService();
      const body = req.body || {};
      const walletId = String(body.walletId || '').trim() || (bitcoin ? bitcoin.walletName : 'default');
      const amountSats = Number(body.amountSats || 0);
      const label = String(body.label || body.memo || '').trim();
      const memo = String(body.memo || '').trim();
      const expiresInSeconds = Number(body.expiresInSeconds || 0) || undefined;
      const receiveTemplate = String(body.receiveTemplate || '').trim();
      const federationXOnlyHex = String(body.federationXOnlyHex || '').trim();
      let address = String(body.address || '').trim();
      const operator = this._httpCallerIsOperator(req);
      if (!receiveTemplate && !address) {
        if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to allocate a Hub wallet address for Payjoin.')) {
          return;
        }
        address = bitcoin ? await bitcoin.getUnusedAddress() : '';
      }
      if (!receiveTemplate && !address) {
        return res.status(400).json({ status: 'error', message: 'Deposit address is required.' });
      }

      const session = await payjoin.createDepositSession({
        walletId,
        amountSats,
        label,
        memo,
        expiresInSeconds,
        address,
        receiveTemplate,
        federationXOnlyHex: federationXOnlyHex || undefined,
        // Anyone may open a session to receive a plain payment; only the operator's sessions get a Hub coin.
        receiverContribution: operator ? payjoinContributionFlag(body) : false
      });

      this._state.content.services.payjoin = this._state.content.services.payjoin || {};
      this._state.content.services.payjoin.available = true;
      this._state.content.services.payjoin.sessions = Number((payjoin.state && payjoin.state.counts && payjoin.state.counts.sessions) || 0);

      return res.json({
        service: 'payjoin',
        bip: 'BIP78',
        asyncPayjoinRoadmap: 'BIP77',
        status: 'success',
        session
      });
    });
  }

  _handlePayjoinSessionsListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      // The list shows every payer's amounts, addresses and proposal txids; a payer reads its own session by id.
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to list Payjoin sessions.')) return;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit || 25)));
      const includeExpired = String(req.query.includeExpired || '').toLowerCase() !== 'false';
      const sessions = payjoin.listSessions({ limit, includeExpired }).map((session) => payjoin.getSession(session.id, {
        includeProposals: true,
        proposalSummariesOnly: true
      }));
      return res.json({
        service: 'payjoin',
        sessions
      });
    });
  }

  _handlePayjoinSessionViewRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      const sessionId = req && req.params ? req.params.sessionId : null;
      if (!sessionId) return res.status(400).json({ status: 'error', message: 'sessionId is required.' });
      // Payers see what they need to pay; proposals and the Hub's contributed coins are the operator's.
      const operator = this._httpCallerIsOperator(req);
      const session = payjoin.getSession(sessionId, operator ? { includeProposals: true } : { view: 'payer' });
      if (!session) return res.status(404).json({ status: 'error', message: 'Payjoin session not found.' });
      return res.json({
        service: 'payjoin',
        session
      });
    });
  }

  _handlePayjoinProposalSubmitRequest (req, res) {
    const contentType = String((req && req.headers && req.headers['content-type']) || '').toLowerCase();
    const accept = String((req && req.headers && req.headers.accept) || '').toLowerCase();
    const bip78Wire = contentType.includes('text/plain') ||
      (accept.includes('text/plain') && !accept.includes('application/json'));

    const run = async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) {
        if (bip78Wire) {
          res.status(503);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.send('Payjoin service unavailable');
        }
        return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      }
      const sessionId = req && req.params ? req.params.sessionId : null;
      if (!sessionId) {
        if (bip78Wire) {
          res.status(400);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.send('sessionId is required');
        }
        return res.status(400).json({ status: 'error', message: 'sessionId is required.' });
      }

      let psbt = '';
      let txhex = '';
      if (typeof req.body === 'string') {
        psbt = String(req.body || '').trim();
      } else {
        const body = req.body || {};
        psbt = String(body.psbt || body.psbtBase64 || '').trim();
        txhex = String(body.txhex || '').trim();
      }

      let bip78Params;
      try {
        bip78Params = payjoinReceiverContribution.parseBip78Params(Object.assign({}, req.query || {}, (!bip78Wire && req.body && req.body.bip78Params) || {}));
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        if (bip78Wire) return res.status(400).json({ errorCode: 'version-unsupported', message: msg, supported: [1] });
        return res.status(400).json({ status: 'error', message: msg });
      }

      let result;
      try {
        result = await payjoin.submitProposal(sessionId, {
          psbt,
          txhex,
          bip78Params,
          receiverContribution: bip78Wire ? undefined : payjoinContributionFlag(req.body || {})
        });
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        if (bip78Wire) return res.status(400).json({ errorCode: (e && e.bip78ErrorCode) || 'original-psbt-rejected', message: msg });
        return res.status(400).json({ status: 'error', message: msg });
      }

      try {
        const prop = result && result.proposal;
        const tid = prop && payjoin.extractProposalTxid(prop);
        if (tid) {
          this._mergePersistedTxLabel(tid, 'payjoin', {
            sessionId: String(sessionId),
            proposalId: prop.id
          });
        }
      } catch (_) {}

      if (bip78Wire) {
        if (result && result.bip78Error) {
          // BIP78 error: the sender should broadcast its original transaction.
          return res.status(400).json(result.bip78Error);
        }
        const out = String((result && result.bip78Psbt) || '').trim();
        res.status(200);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.send(out);
      }
      if (!this._httpCallerIsOperator(req)) {
        // The payer gets its answer, not the session's other proposals or the Hub's coin details.
        return res.json({
          status: result.status,
          sessionId: result.sessionId,
          proposalId: result.proposal && result.proposal.id,
          bip78Psbt: result.bip78Psbt,
          bip78Error: result.bip78Error,
          session: payjoin.getSession(result.sessionId, { view: 'payer' })
        });
      }
      return res.json(result);
    };

    if (bip78Wire) {
      return Promise.resolve().then(run).catch((err) => {
        const msg = err && err.message ? err.message : String(err);
        try {
          res.status(500);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.send(msg);
        } catch (_) {}
      });
    }
    return this.http.jsonOrShell(req, res, run);
  }

  /**
   * POST /services/payjoin/sessions/:sessionId/contribute (legacy alias: …/acp-hub-boost; mirrors: /payments/payjoin/…, /services/bitcoin/payjoin/…)
   * Admin: run the BIP78 receiver contribution for the session's latest proposal (or `psbt` in the body).
   * Body may carry BIP78 parameters as `bip78Params` ({ additionalfeeoutputindex, maxadditionalfeecontribution, minfeerate }).
   */
  _handlePayjoinContributeRequest (req, res) {
    const token = SetupService.extractBearerToken(req);
    if (!this.setup.verifyAdminToken(token)) {
      return res.status(401).json({
        status: 'error',
        message: 'Admin token required. The Hub wallet contributes and signs an input.'
      });
    }
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      const sessionId = req && req.params ? String(req.params.sessionId || '').trim() : '';
      if (!sessionId) return res.status(400).json({ status: 'error', message: 'sessionId is required.' });
      const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
      let out;
      try {
        out = await payjoin.contributeToProposal(sessionId, {
          psbt: String(body.psbt || body.psbtBase64 || '').trim() || undefined,
          bip78Params: body.bip78Params ? payjoinReceiverContribution.parseBip78Params(body.bip78Params) : undefined
        });
      } catch (e) {
        const message = e && e.message ? e.message : String(e);
        return res.status(/not found/i.test(message) ? 404 : 400).json({ status: 'error', message });
      }
      return res.json({
        status: 'success',
        type: 'PayjoinReceiverContribution',
        sessionId,
        proposalId: out.proposalId,
        psbtBase64: out.psbtBase64,
        contribution: out.receiverContribution,
        note: 'The sender re-signs its inputs with SIGHASH_ALL, then finalizes and broadcasts.'
      });
    });
  }

  _getPayjoinMailbox () {
    const payjoin = this._getPayjoinService();
    if (!payjoin || !payjoin.mailbox) return null;
    return payjoin.mailbox;
  }

  _handlePayjoinMailboxesListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      // Mailbox ids are capabilities; listing them is for the operator only.
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to list Payjoin mailboxes.')) return;
      const includeExpired = String((req.query && req.query.includeExpired) || '') === '1' ||
        String((req.query && req.query.includeExpired) || '').toLowerCase() === 'true';
      const limit = Number((req.query && req.query.limit) || 25);
      return res.json({
        status: 'success',
        service: 'payjoin',
        mode: 'bip77_async_mailbox_experimental',
        mailboxes: mailbox.listMailboxes({ includeExpired, limit })
      });
    });
  }

  _handlePayjoinMailboxCreateRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
      try {
        const created = mailbox.createMailbox({
          sessionId: body.sessionId,
          ttlMs: body.ttlMs != null ? body.ttlMs : (body.expiresInSeconds != null ? Number(body.expiresInSeconds) * 1000 : undefined)
        });
        return res.status(201).json({
          status: 'success',
          service: 'payjoin',
          mode: 'bip77_async_mailbox_experimental',
          mailbox: created,
          note: 'Opaque enqueue/poll only. markDelivered ≠ Payjoin settled.'
        });
      } catch (e) {
        const status = e && e.code === 'MAILBOX_LIMIT' ? 429 : 400;
        return res.status(status).json({ status: 'error', message: e && e.message ? e.message : String(e) });
      }
    });
  }

  /** POST /services/payjoin/sessions/:sessionId/cancel — admin (SatoshiPortal `cancelReceive`). */
  _handlePayjoinSessionCancelRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to cancel a Payjoin session.')) return;
      try {
        const session = await payjoin.cancelSession(req.params && req.params.sessionId);
        return res.json({ service: 'payjoin', session });
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        return res.status(/not found/i.test(msg) ? 404 : 409).json({ status: 'error', message: msg });
      }
    });
  }

  /** GET /services/payjoin/sends — admin. */
  _handlePayjoinSendsListRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to list Payjoin sends.')) return;
      return res.json({ service: 'payjoin', sends: payjoin.listSends({ limit: req.query && req.query.limit }) });
    });
  }

  /**
   * POST /services/payjoin/sends — admin (SatoshiPortal `send`): pay `{ bip21, feeRateSatVb?, maxAdditionalFeeContributionSats?, dryRun? }`
   * from the Hub wallet through BIP78. Needs `walletSend` enabled (`FABRIC_PAYJOIN_INTERNAL=1`). Nothing is broadcast when the receiver fails.
   */
  _handlePayjoinSendCreateRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to pay from the Hub wallet.')) return;
      if (!payjoin.operationEnabled('walletSend')) {
        return res.status(403).json({ status: 'error', message: 'Internal Payjoin is off on this Hub (payjoin.internal.enable / FABRIC_PAYJOIN_INTERNAL=1).' });
      }
      const body = (req.body && typeof req.body === 'object') ? req.body : {};
      try {
        const send = await payjoin.createSend({
          bip21: body.bip21 || body.uri,
          feeRateSatVb: body.feeRateSatVb,
          maxAdditionalFeeContributionSats: body.maxAdditionalFeeContributionSats,
          dryRun: body.dryRun === true,
          operation: 'walletSend'
        });
        if (send.txid) {
          try { this._mergePersistedTxLabel(String(send.txid), 'payjoin_send', { sendId: send.id, destination: send.address }); } catch (_) {}
        }
        return res.status(send.status === 'failed' ? 400 : 200).json({ service: 'payjoin', send });
      } catch (e) {
        return res.status(400).json({ status: 'error', message: e && e.message ? e.message : String(e) });
      }
    });
  }

  /** GET /services/payjoin/sends/:sendId — admin. */
  _handlePayjoinSendViewRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to view a Payjoin send.')) return;
      const send = payjoin.getSend(req.params && req.params.sendId);
      if (!send) return res.status(404).json({ status: 'error', message: 'Payjoin send not found.' });
      return res.json({ service: 'payjoin', send });
    });
  }

  /** POST /services/payjoin/sends/:sendId/cancel — admin (SatoshiPortal `cancelSend`). */
  _handlePayjoinSendCancelRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      if (!payjoin) return res.status(503).json({ status: 'error', message: 'Payjoin service unavailable' });
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required to cancel a Payjoin send.')) return;
      try {
        const send = await payjoin.cancelSend(req.params && req.params.sendId);
        return res.json({ service: 'payjoin', send });
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        return res.status(/not found/i.test(msg) ? 404 : 409).json({ status: 'error', message: msg });
      }
    });
  }

  /** GET /services/payjoin/operations — which Hub operations settle through Payjoin here. */
  _handlePayjoinOperationsRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const payjoin = this._getPayjoinService();
      const settings = payjoin ? payjoin._operationSettings() : { enable: false };
      return res.json({
        service: 'payjoin',
        internal: !!(settings.internal && settings.internal.enable === true),
        operations: payjoinInternalOperations.listOperations(settings)
      });
    });
  }

  /** /services/payjoin/v2[/…] — BIP77 OHTTP directory stub. */
  _handlePayjoinV2StubRequest (req, res) {
    return res.status(501).json({
      status: 'error',
      code: 'not_implemented',
      feature: 'bip77-ohttp',
      message: 'BIP77 (OHTTP relay + Payjoin directory) is not implemented on this Hub; use BIP78 pj= or the experimental /services/payjoin/mailboxes.'
    });
  }

  _handlePayjoinMailboxEnqueueRequest (req, res) {
    const contentType = String((req && req.headers && req.headers['content-type']) || '').toLowerCase();
    const run = async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      const mailboxId = req && req.params ? req.params.mailboxId : null;
      let blob = null;
      let role = 'payer_reply';
      if (typeof req.body === 'string') {
        blob = req.body;
        role = String((req.query && req.query.role) || 'payer_reply');
      } else {
        const body = req.body || {};
        blob = body.blobBase64 || body.blob || body.psbt || body.psbtBase64 || '';
        role = body.role || (req.query && req.query.role) || 'payer_reply';
        if (body.blobBase64) {
          try {
            blob = Buffer.from(String(body.blobBase64), 'base64');
          } catch (_) {
            blob = body.blobBase64;
          }
        }
      }
      try {
        const result = mailbox.enqueue(mailboxId, blob, { role });
        return res.json({
          status: 'success',
          service: 'payjoin',
          mode: 'bip77_async_mailbox_experimental',
          ...result
        });
      } catch (e) {
        const code = e && e.code;
        const status = code === 'MAILBOX_NOT_FOUND' ? 404 : code === 'MAILBOX_EXPIRED' ? 410 : 400;
        return res.status(status).json({ status: 'error', message: e && e.message ? e.message : String(e), code });
      }
    };
    if (contentType.includes('text/plain')) {
      return Promise.resolve().then(run).catch((err) => {
        res.status(500).json({ status: 'error', message: err && err.message ? err.message : String(err) });
      });
    }
    return this.http.jsonOrShell(req, res, run);
  }

  _handlePayjoinMailboxPollRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      const mailboxId = req && req.params ? req.params.mailboxId : null;
      const q = (req && req.query) || {};
      try {
        if (q.meta === '1' || q.meta === 'true') {
          return res.json({
            status: 'success',
            mailbox: mailbox.getMailbox(mailboxId)
          });
        }
        const pending = mailbox.pendingFor(mailboxId, {
          after: q.after,
          role: q.role,
          includeDelivered: q.includeDelivered === '1' || q.includeDelivered === 'true'
        });
        if (!pending.entries.length) {
          return res.status(404).json({
            status: 'error',
            message: 'No pending mailbox entries.',
            code: 'MAILBOX_EMPTY',
            mailbox: pending.mailbox
          });
        }
        return res.json({
          status: 'success',
          service: 'payjoin',
          mode: 'bip77_async_mailbox_experimental',
          ...pending
        });
      } catch (e) {
        const code = e && e.code;
        const status = code === 'MAILBOX_NOT_FOUND' ? 404 : code === 'MAILBOX_EXPIRED' ? 410 : 400;
        return res.status(status).json({ status: 'error', message: e && e.message ? e.message : String(e), code });
      }
    });
  }

  _handlePayjoinMailboxDeliveredRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      const mailboxId = req && req.params ? req.params.mailboxId : null;
      const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
      try {
        const result = mailbox.markDelivered(
          mailboxId,
          body.contentHash || body.hash,
          body.peerKey || body.peer || 'http-poller'
        );
        return res.json({ status: 'success', ...result });
      } catch (e) {
        const code = e && e.code;
        const status = code === 'MAILBOX_NOT_FOUND' ? 404 : 400;
        return res.status(status).json({ status: 'error', message: e && e.message ? e.message : String(e), code });
      }
    });
  }

  _handlePayjoinMailboxClaimRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const mailbox = this._getPayjoinMailbox();
      if (!mailbox) {
        return res.status(503).json({ status: 'error', message: 'BIP77 experimental mailbox unavailable' });
      }
      const mailboxId = req && req.params ? req.params.mailboxId : null;
      const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
      try {
        const result = mailbox.claim(
          mailboxId,
          body.contentHash || body.hash,
          body.claimant || body.peerKey || body.pubkey
        );
        return res.json({ status: 'success', ...result });
      } catch (e) {
        const code = e && e.code;
        const status = code === 'CLAIM_HELD' ? 409 : code === 'MAILBOX_NOT_FOUND' ? 404 : code === 'MAILBOX_EXPIRED' ? 410 : 400;
        return res.status(status).json({
          status: 'error',
          message: e && e.message ? e.message : String(e),
          code,
          claim: e && e.claim
        });
      }
    });
  }

  async _executeBitcoinServiceMethod (method, params = {}) {
    const action = String(method || '').trim().toLowerCase();
    const bitcoin = this._getBitcoinService();
    const doesNotRequireBitcoin = [
      'getbitcoinstatus',
      'status',
      'getpayjoinstatus',
      'payjoinstatus',
      'createpayjoindeposit',
      'listpayjoinsessions',
      'getpayjoinsession',
      'submitpayjoinproposal'
    ];
    if (!bitcoin && !doesNotRequireBitcoin.includes(action)) {
      return { status: 'error', message: 'Bitcoin service unavailable' };
    }

    switch (action) {
      case 'status':
      case 'getbitcoinstatus': {
        const status = await this._collectBitcoinStatus({ force: true });
        return status;
      }
      case 'listblocks': {
        const aroundParam = params.around != null ? Math.floor(Number(params.around)) : NaN;
        if (Number.isFinite(aroundParam) && aroundParam >= 0) {
          const { bitcoinBlockWindowRange } = require('../functions/bitcoinBlockSummary');
          let tipHeight = null;
          try {
            const tip = await bitcoin._makeRPCRequest('getblockcount', []);
            tipHeight = tip != null && Number.isFinite(Number(tip)) ? Number(tip) : null;
          } catch (_) { /* ignore */ }
          const range = bitcoinBlockWindowRange({
            around: aroundParam,
            before: params.before != null ? Number(params.before) : 10,
            after: params.after != null ? Number(params.after) : 2,
            tipHeight
          });
          if (!range) return { status: 'error', message: 'Valid around height is required.' };
          return this._listBitcoinBlockSummaries(bitcoin, range);
        }
        const status = await this._collectBitcoinStatus({ force: true });
        if (!status || !status.available) return status || { status: 'error', message: 'Bitcoin service unavailable' };
        const limit = Math.max(1, Math.min(100, Number(params.limit || 25)));
        return (status.recentBlocks || []).slice(0, limit);
      }
      case 'getblock': {
        const blockhash = String(params.blockhash || params.hash || '').trim();
        if (!blockhash) return { status: 'error', message: 'Block hash is required.' };
        return bitcoin._makeRPCRequest('getblock', [blockhash, 2]);
      }
      case 'listtransactions': {
        const limit = Math.max(1, Math.min(100, Number(params.limit || 25)));
        const rpcToken = params.adminToken || params.token;
        const isAdmin = this.setup && typeof this.setup.verifyAdminToken === 'function' && this.setup.verifyAdminToken(rpcToken);

        if (isAdmin) {
          const verbose = await bitcoin._makeRPCRequest('getrawmempool', [true]).catch(() => ({}));
          const txids = Object.keys(verbose || {})
            .sort((a, b) => Number((verbose[b] && verbose[b].time) || 0) - Number((verbose[a] && verbose[a].time) || 0))
            .slice(0, limit);

          const transactions = await Promise.all(txids.map(async (txid) => {
            try {
              const tx = await bitcoin._makeRPCRequest('getrawtransaction', [txid, true]);
              return {
                ...tx,
                confirmations: 0,
                blockhash: null,
                height: null,
                time: (verbose[txid] && verbose[txid].time) || tx.time || null
              };
            } catch (e) {
              return null;
            }
          }));

          return transactions.filter(Boolean);
        }

        const addressesParam = String(params.addresses || '').trim();
        const watchAddrs = new Set(addressesParam.split(',').map((a) => String(a).trim()).filter(Boolean));
        const rows = await this._filterMempoolPaymentSummariesForAddresses(bitcoin, watchAddrs, limit);
        return rows.map((row) => ({
          txid: row.txid,
          confirmations: 0,
          blockhash: null,
          height: null,
          time: row.time,
          fee: row.fee,
          vsize: row.vsize,
          value: row.value
        }));
      }
      case 'listpeers':
      case 'getpeerinfo': {
        const peers = await bitcoin._makeRPCRequest('getpeerinfo', []).catch(() => []);
        return Array.isArray(peers) ? peers : [];
      }
      case 'getnetworksummary': {
        const [networkInfo, blockchain, deployments] = await Promise.all([
          bitcoin._makeRPCRequest('getnetworkinfo', []).catch(() => null),
          bitcoin._makeRPCRequest('getblockchaininfo', []).catch(() => null),
          bitcoin._makeRPCRequest('getdeploymentinfo', []).catch(() => null)
        ]);
        return { networkInfo, blockchain, deployments };
      }
      case 'generateblock': {
        const rpcToken = params.adminToken || params.token;
        if (!this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required for block generation.' };
        }
        if (bitcoin.network !== 'regtest') {
          return { status: 'error', message: 'Block generation is only available on regtest.' };
        }

        const count = Math.max(1, Math.min(10, Number(params.count || 1)));
        // Always use Hub's wallet so coinbase rewards go to the Hub node.
        const address = await bitcoin.getUnusedAddress();
        const hashes = [];

        for (let i = 0; i < count; i++) {
          const generated = await bitcoin._makeRPCRequest('generatetoaddress', [1, address]);
          if (Array.isArray(generated)) hashes.push(...generated);
          else if (generated) hashes.push(generated);
        }

        await this._collectBitcoinStatus({ force: true });
        return {
          status: 'success',
          network: bitcoin.network,
          address,
          count,
          blockHashes: hashes
        };
      }
      case 'gettransaction': {
        const txhash = String(params.txhash || params.txid || '').trim();
        if (!txhash) return { status: 'error', message: 'Transaction hash is required.' };
        try {
          return await bitcoin._makeRPCRequest('getrawtransaction', [txhash, true]);
        } catch (error) {
          if (error && error.code === -5) {
            return {
              status: 'error',
              message: 'Transaction not found or txindex is disabled.',
              details: error.message
            };
          }
          throw error;
        }
      }
      case 'getwalletsummary': {
        const rpcToken = params.adminToken || params.token;
        if (!this.setup || typeof this.setup.verifyAdminToken !== 'function' || !this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required to read the Hub wallet summary.' };
        }
        const walletId = String(params.walletId || bitcoin.walletName || '');
        const balances = await bitcoin.getBalances().catch(() => ({}));
        return {
          walletId,
          network: bitcoin.network,
          balances: balances || {},
          summary: {
            trusted: balances && balances.trusted != null ? balances.trusted : 0,
            untrustedPending: balances && balances.untrusted_pending != null ? balances.untrusted_pending : 0,
            immature: balances && balances.immature != null ? balances.immature : 0
          }
        };
      }
      case 'getwalletaddress': {
        const rpcToken = params.adminToken || params.token;
        if (!this.setup || typeof this.setup.verifyAdminToken !== 'function' || !this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required for Hub wallet receive addresses.' };
        }
        const walletId = String(params.walletId || bitcoin.walletName || '');
        const address = await bitcoin.getUnusedAddress();
        return { walletId, network: bitcoin.network, address };
      }
      case 'listwalletutxos': {
        const rpcToken = params.adminToken || params.token;
        if (!this.setup || typeof this.setup.verifyAdminToken !== 'function' || !this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required to list Hub wallet UTXOs.' };
        }
        const walletId = String(params.walletId || bitcoin.walletName || '');
        const utxos = await bitcoin._listUnspent();
        return {
          walletId,
          network: bitcoin.network,
          utxos: Array.isArray(utxos) ? utxos : []
        };
      }
      case 'sendpayment': {
        const rpcToken = params.adminToken || params.token;
        if (!this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required to spend from the Hub wallet (bridge payment).' };
        }
        const dest = this._paymentDestination(params);
        const to = dest.address;
        const amountSats = Number(params.amountSats || dest.amountSats || 0);
        const amountBTC = Number((amountSats / 100000000).toFixed(8));
        const memo = String(params.memo || '');
        const walletId = String(params.walletId || bitcoin.walletName || '');

        if (!to) return { status: 'error', message: 'Destination address is required.' };
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return { status: 'error', message: 'amountSats must be a positive integer.' };
        }

        if (dest.bip21) {
          let send;
          try {
            send = await this._maybePayjoinSend(params, amountSats);
          } catch (err) {
            return { status: 'error', message: err && err.message ? err.message : String(err), payjoin: err && err.payjoinSend };
          }
          if (send) {
            return {
              walletId,
              network: bitcoin.network,
              payment: { txid: send.txid, destination: send.address, amountSats: send.amountSats, amountBTC, payjoin: true, payjoinSendId: send.id }
            };
          }
        }

        const txid = await bitcoin._processSpendMessage({
          destination: to,
          amount: amountBTC,
          comment: memo
        });

        try {
          if (txid) this._mergePersistedTxLabel(String(txid), 'bridge_payment', { destination: to, memo: memo || undefined });
        } catch (_) {}

        return {
          walletId,
          network: bitcoin.network,
          payment: {
            txid,
            destination: to,
            amountSats: Math.round(amountSats),
            amountBTC
          }
        };
      }
      case 'verifyl1payment': {
        const txid = String(params.txid || '').trim();
        const addr = String(params.address || params.to || '').trim();
        const amountSats = Number(params.amountSats || 0);
        if (!txid) return { status: 'error', message: 'txid is required.' };
        if (!addr) return { status: 'error', message: 'address is required.' };
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return { status: 'error', message: 'amountSats must be a positive integer.' };
        }
        const detail = await this._l1PaymentVerificationDetail(bitcoin, txid, addr, amountSats);
        return {
          verified: !!detail.verified,
          confirmations: detail.confirmations,
          inMempool: !!detail.inMempool,
          matchedSats: detail.matchedSats,
          network: bitcoin.network,
          txid,
          address: addr,
          amountSats: Math.round(amountSats)
        };
      }
      case 'getpayjoinstatus':
      case 'payjoinstatus': {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        return payjoin.getCapabilities();
      }
      case 'createpayjoindeposit': {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const receiveTemplate = String(params.receiveTemplate || '').trim();
        const federationXOnlyHex = String(params.federationXOnlyHex || '').trim();
        let address = String(params.address || '').trim();
        if (!receiveTemplate) {
          address = address || (bitcoin ? await bitcoin.getUnusedAddress() : '');
        }
        if (!receiveTemplate && !address) return { status: 'error', message: 'address is required' };
        return payjoin.createDepositSession({
          walletId: String(params.walletId || (bitcoin && bitcoin.walletName) || ''),
          amountSats: Number(params.amountSats || 0),
          label: String(params.label || params.memo || ''),
          memo: String(params.memo || ''),
          expiresInSeconds: Number(params.expiresInSeconds || 0) || undefined,
          address,
          receiveTemplate,
          federationXOnlyHex: federationXOnlyHex || undefined
        });
      }
      case 'listpayjoinsessions': {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const limit = Math.max(1, Math.min(200, Number(params.limit || 25)));
        const includeExpired = !!params.includeExpired;
        return payjoin.listSessions({ limit, includeExpired }).map((session) => payjoin.getSession(session.id, { includeProposals: false }));
      }
      case 'getpayjoinsession': {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const sessionId = String(params.sessionId || params.id || '').trim();
        if (!sessionId) return { status: 'error', message: 'sessionId is required.' };
        const session = payjoin.getSession(sessionId, { includeProposals: true });
        if (!session) return { status: 'error', message: 'Payjoin session not found.' };
        return session;
      }
      case 'submitpayjoinproposal': {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const sessionId = String(params.sessionId || params.id || '').trim();
        if (!sessionId) return { status: 'error', message: 'sessionId is required.' };
        return payjoin.submitProposal(sessionId, {
          psbt: params.psbt,
          txhex: params.txhex
        });
      }
      default:
        return { status: 'error', message: `Unknown bitcoin method: ${method}` };
    }
  }

  _handleBitcoinRPCRequest (req, res) {
    const body = (req && req.body && typeof req.body === 'object') ? req.body : {};
    // Bitcoind-compatible JSON-RPC 2.0 (params array) — passthrough + local verifymessage.
    if (body.jsonrpc === '2.0' && typeof body.method === 'string') {
      return Promise.resolve()
        .then(() => this._hubBitcoindJsonRpc(body, res, { isAdmin: this._isSetupAdminRequest(req) }))
        .catch((error) => {
          const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;
          res.setHeader('Content-Type', 'application/json');
          return res.status(500).json({
            jsonrpc: '2.0',
            error: { code: -32603, message: error && error.message ? error.message : String(error) },
            id
          });
        });
    }
    const method = body.method || body.action || '';
    const params = (body.params && typeof body.params === 'object') ? body.params : body;
    return Promise.resolve()
      .then(() => this._executeBitcoinServiceMethod(method, params))
      .then((result) => {
        if (result && result.status === 'error') return res.status(400).json(result);
        return res.json(result);
      })
      .catch((error) => {
        return res.status(500).json({
          status: 'error',
          message: error && error.message ? error.message : String(error)
        });
      });
  }

  /**
   * POST /services/bitcoin with body { jsonrpc: '2.0', method, params: [], id }.
   * - verifymessage: implemented locally (no bitcoind) using tiny-secp256k1 + bitcoinjs-lib.
   * - other methods: forwarded to Fabric Bitcoin service RPC when available (passthrough to bitcoind),
   *   subject to {@link bitcoindRpcAccess}: read-only methods are public, the rest need the admin token.
   * @param {Object} body JSON-RPC request body
   * @param {Object} res Express response
   * @param {Object} [opts]
   * @param {boolean} [opts.isAdmin] caller presented a valid admin token
   */
  async _hubBitcoindJsonRpc (body, res, opts = {}) {
    const method = String(body.method || '').trim();
    const params = Array.isArray(body.params) ? body.params : [];
    const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;
    if (method !== 'verifymessage') {
      const access = bitcoindRpcAccess(method, { isAdmin: opts.isAdmin === true });
      if (!access.allowed) {
        res.setHeader('Content-Type', 'application/json');
        return res.status(access.status).json({
          jsonrpc: '2.0',
          error: { code: -32600, message: access.message },
          id
        });
      }
    }
    const reply = (err, result) => {
      res.setHeader('Content-Type', 'application/json');
      if (err) {
        const msg = err && err.message ? err.message : String(err);
        return res.status(200).json({
          jsonrpc: '2.0',
          error: { code: typeof err.code === 'number' ? err.code : -1, message: msg },
          id
        });
      }
      return res.status(200).json({ jsonrpc: '2.0', result, id });
    };

    const bitcoin = this._getBitcoinService();
    const netName = (bitcoin && bitcoin.settings && bitcoin.settings.network) || 'regtest';

    if (method === 'verifymessage') {
      const [addr, sig, msg] = params;
      if (addr == null || sig == null || msg === undefined) {
        return reply(Object.assign(new Error('verifymessage requires address, signature, message'), { code: -32602 }));
      }
      try {
        const ok = bitcoinCoreMessage.verifyMessage(String(addr), String(sig), String(msg), netName);
        return reply(null, ok);
      } catch (e) {
        return reply(e);
      }
    }

    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') {
      return reply(new Error('Bitcoin RPC unavailable (Hub has no upstream bitcoind)'));
    }

    try {
      const result = await bitcoin._makeRPCRequest(method, params);
      return reply(null, result);
    } catch (e) {
      const err = e && (e.message || e.code) ? e : new Error(String(e));
      if (err && typeof err === 'object' && err.code !== undefined && !err.message) {
        return reply(Object.assign(new Error(JSON.stringify(err)), { code: err.code }));
      }
      return reply(err);
    }
  }

  _serializedLightningRpc (fn) {
    const p = this._lightningRpcQueue.then(() => fn());
    this._lightningRpcQueue = p.catch(() => {});
    return p;
  }

  _handleLightningStatusRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const stub = this.settings.lightning && this.settings.lightning.stub === true;
      if (stub) {
        return res.status(200).json({
          available: true,
          status: 'STUB',
          service: 'lightning',
          message: 'Lightning stub enabled for UI testing. Invoices and payments are simulated.'
        });
      }
      if (this.lightning) {
        try {
          // Serialize RPC to avoid CLN connection contention (concurrent listfunds can timeout)
          const info = await this._serializedLightningRpc(() => this.lightning._makeRPCRequest('getinfo', []));
          const funds = await this._serializedLightningRpc(() =>
            this.lightning._makeRPCRequest('listfunds', [], 60000)
          ).catch(() => ({ outputs: [], channels: [] }));
          const addresses = Array.isArray(info.address) ? info.address : [];
          const bindings = Array.isArray(info.binding) ? info.binding : [];
          const addr = addresses.find((a) => a && (a.type === 'ipv4' || a.type === 'ipv6')) || addresses[0];
          const bind = bindings.find((b) => b && (b.type === 'ipv4' || b.type === 'ipv6')) || bindings[0];
          const hostPort = (addr && addr.address && addr.port ? `${addr.address}:${addr.port}` : null) ||
            (bind && bind.address && bind.port ? `${bind.address}:${bind.port}` : null);
          let depositAddress = null;
          let balanceSats = 0;
          try {
            const newaddr = await this._serializedLightningRpc(() => this.lightning._makeRPCRequest('newaddr', ['p2tr']));
            depositAddress = newaddr.p2tr || newaddr.bech32 || null;
          } catch (_) {}
          const outputs = Array.isArray(funds.outputs) ? funds.outputs : [];
          let balanceUnconfirmedSats = 0;
          let balanceImmatureSats = 0;
          for (const o of outputs) {
            const amt = o.amount_msat != null ? Math.floor(Number(o.amount_msat) / 1000) : (o.amount_sat != null ? Number(o.amount_sat) : 0);
            const status = String(o.status || '').toLowerCase();
            if (status === 'confirmed') balanceSats += amt;
            else if (status === 'unconfirmed') balanceUnconfirmedSats += amt;
            else if (status === 'immature') balanceImmatureSats += amt;
          }
          // Fallback: if outputs exist but all sums are 0, sum non-spent (handles unexpected status values)
          if (outputs.length > 0 && balanceSats === 0 && balanceUnconfirmedSats === 0 && balanceImmatureSats === 0) {
            for (const o of outputs) {
              if (String(o.status || '').toLowerCase() !== 'spent') {
                const amt = o.amount_msat != null ? Math.floor(Number(o.amount_msat) / 1000) : (o.amount_sat != null ? Number(o.amount_sat) : 0);
                balanceUnconfirmedSats += amt;
              }
            }
          }
          return res.status(200).json({
            available: true,
            status: 'RUNNING',
            service: 'lightning',
            node: {
              id: info.id,
              alias: info.alias,
              color: info.color,
              address: hostPort,
              addresses,
              binding: bind ? `${bind.address}:${bind.port}` : null,
              depositAddress,
              balanceSats,
              balanceUnconfirmedSats: balanceUnconfirmedSats > 0 ? balanceUnconfirmedSats : undefined,
              balanceImmatureSats: balanceImmatureSats > 0 ? balanceImmatureSats : undefined
            },
            message: 'Lightning node is running.'
          });
        } catch (err) {
          return res.status(200).json({
            available: false,
            status: 'ERROR',
            service: 'lightning',
            message: err && err.message ? err.message : 'Lightning node error.'
          });
        }
      }
      return res.status(200).json({
        available: false,
        status: 'NOT_CONFIGURED',
        service: 'lightning',
        message: 'Lightning runs automatically with regtest. Use regtest for local development.'
      });
    });
  }

  _handleLightningCollectionRequest (req, res) {
    return this.http.jsonOrShell(req, res, async () => {
      const stub = this.settings.lightning && this.settings.lightning.stub === true;
      const pathName = req && req.path ? req.path : '/services/lightning';
      if (stub) {
        if (pathName.includes('/channels')) {
          return res.status(200).json({ channels: [], outputs: [] });
        }
        if (pathName.includes('/invoices')) {
          return res.status(200).json({ invoices: [] });
        }
        if (pathName.includes('/payments')) {
          return res.status(200).json({ payments: [] });
        }
        if (pathName.includes('/decodes')) {
          return res.status(200).json({ decodes: [] });
        }
        return res.status(200).json({ invoices: [], payments: [], decodes: [] });
      }
      if (this.lightning) {
        try {
          if (pathName.includes('/channels')) {
            const funds = await this._serializedLightningRpc(() =>
              this.lightning._makeRPCRequest('listfunds', [], 60000)
            ).catch(() => ({ outputs: [], channels: [] }));
            return res.status(200).json({ channels: funds.channels || [], outputs: funds.outputs || [] });
          }
          if (pathName.includes('/invoices')) {
            const list = await this.lightning._makeRPCRequest('listinvoices', []);
            return res.status(200).json({ invoices: list.invoices || [] });
          }
          if (pathName.includes('/payments')) {
            const list = await this.lightning._makeRPCRequest('listpays', []);
            return res.status(200).json({ payments: list.pays || [] });
          }
          return res.status(200).json({ invoices: [], payments: [], decodes: [], channels: [] });
        } catch (err) {
          return res.status(503).json({
            available: false,
            status: 'ERROR',
            service: 'lightning',
            message: err && err.message ? err.message : 'Lightning request failed.'
          });
        }
      }
      return res.status(503).json({
        available: false,
        status: 'UNAVAILABLE',
        service: 'lightning',
        path: pathName,
        message: 'Lightning runs automatically with regtest. Use regtest for local development.'
      });
    });
  }

  /** Close a Lightning channel (REST: DELETE …/channels/:channelId). */
  _handleLightningChannelDeleteRequest (req, res) {
    const stub = this.settings.lightning && this.settings.lightning.stub === true;
    const raw = req && req.params && req.params.channelId != null ? String(req.params.channelId) : '';
    let channelId = raw.trim();
    try {
      channelId = decodeURIComponent(channelId);
    } catch (_) {}
    if (!channelId) {
      return res.status(400).json({ error: 'channelId is required' });
    }
    if (stub) {
      return res.status(200).json({ closed: true, stub: true, channelId });
    }
    if (this.lightning && !this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required for live Lightning mutations.')) {
      return;
    }
    if (!this.lightning) {
      return res.status(503).json({
        available: false,
        status: 'UNAVAILABLE',
        service: 'lightning',
        message: 'Lightning runs automatically with regtest. Use regtest for local development.'
      });
    }
    return this.http.jsonOrShell(req, res, async () => {
      try {
        const result = await this._serializedLightningRpc(() =>
          this.lightning._makeRPCRequest('close', [channelId])
        );
        return res.status(200).json({ closed: true, result, channelId });
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        return res.status(500).json({ error: msg, channelId });
      }
    });
  }

  _handleLightningMutationRequest (req, res) {
    const pathName = (req && req.path ? req.path : '').toLowerCase();
    const stub = this.settings.lightning && this.settings.lightning.stub === true;
    const body = req && req.body ? req.body : {};

    if (stub) {
      if (pathName.endsWith('/invoices') || pathName.includes('/invoice')) {
        const amountSats = Number(body.amountSats || 0);
        const memo = String(body.memo || '').trim() || 'stub invoice';
        return res.status(200).json({
          invoice: `lnbc${amountSats}n1stub${Buffer.from(memo).toString('base64').slice(0, 40)}`,
          paymentHash: 'stub_' + Date.now(),
          amountSats,
          memo,
          stub: true
        });
      }
      if (pathName.endsWith('/decodes') || pathName.includes('/decode')) {
        const invoice = String(body.invoice || '').trim();
        return res.status(200).json({
          decoded: {
            paymentHash: invoice ? 'stub_decode_' + invoice.slice(0, 20) : 'stub',
            numSatoshis: invoice.match(/\d+/) ? parseInt(invoice.match(/\d+/)[0], 10) : 0,
            description: 'Stub decoded invoice'
          },
          stub: true
        });
      }
      if (pathName.endsWith('/payments') || pathName.includes('/pay')) {
        return res.status(200).json({
          payment: { preimage: 'stub_preimage', paymentHash: 'stub_pay_' + Date.now() },
          stub: true
        });
      }
    }

    if (this.lightning) {
      if (!this._requireAdminTokenForHubWalletHttp(req, res, 'Admin token required for live Lightning mutations.')) {
        return;
      }
      return this.http.jsonOrShell(req, res, async () => {
        try {
          if (pathName.endsWith('/invoices') || pathName.includes('/invoice')) {
            const amountSats = Number(body.amountSats || 0);
            const memo = String(body.memo || '').trim() || 'Hub invoice';
            const msat = Math.max(1000, amountSats * 1000);
            const inv = await this.lightning.createInvoice(String(msat), memo, memo);
            return res.status(200).json({
              invoice: inv.bolt11,
              paymentHash: inv.paymentHash,
              amountSats,
              memo
            });
          }
          if (pathName.endsWith('/decodes') || pathName.includes('/decode')) {
            const invoice = String(body.invoice || '').trim();
            if (!invoice) return res.status(400).json({ error: 'invoice required' });
            const decoded = await this.lightning._makeRPCRequest('decodepay', [invoice]);
            return res.status(200).json({
              decoded: {
                paymentHash: decoded.payment_hash,
                numSatoshis: decoded.amount_msat ? Math.floor(Number(decoded.amount_msat) / 1000) : 0,
                description: decoded.description || ''
              }
            });
          }
          if (pathName.endsWith('/payments') || pathName.includes('/pay')) {
            const invoice = String(body.invoice || '').trim();
            if (!invoice) return res.status(400).json({ error: 'invoice required' });
            const pay = await this.lightning._makeRPCRequest('pay', [invoice]);
            return res.status(200).json({
              payment: { preimage: pay.payment_preimage, paymentHash: pay.payment_hash }
            });
          }
          if (pathName.endsWith('/channels') || pathName.includes('/channel')) {
            const peerId = String(body.peerId || body.peer_id || '').trim();
            const remote = String(body.remote || '').trim();
            const amountSats = Number(body.amountSats || body.amount_sats || 0);
            const pushMsat = body.pushMsat != null ? Number(body.pushMsat) : (body.push_msat != null ? Number(body.push_msat) : null);
            let connectString = remote;
            if (connectString && peerId && !connectString.includes('@')) {
              connectString = `${peerId}@${connectString}`;
            }
            const resolvedPeerId = connectString && connectString.includes('@')
              ? connectString.split('@')[0].trim()
              : peerId;
            if (!resolvedPeerId) return res.status(400).json({ error: 'peerId or remote (id@ip:port) required' });
            if (amountSats < 10000) return res.status(400).json({ error: 'amountSats must be at least 10000' });
            if (connectString) {
              const maxConnectAttempts = 3;
              let lastConnectErr = null;
              for (let attempt = 1; attempt <= maxConnectAttempts; attempt++) {
                try {
                  await this.lightning.connectTo(connectString);
                  lastConnectErr = null;
                  break;
                } catch (err) {
                  lastConnectErr = err;
                  const msg = err && err.message ? err.message : String(err);
                  if (msg.includes('already connected')) {
                    lastConnectErr = null;
                    break;
                  }
                  if (msg.includes('Bad file descriptor') && attempt < maxConnectAttempts) {
                    await new Promise(r => setTimeout(r, 1500 * attempt));
                    continue;
                  }
                  if (msg.includes('Bad file descriptor') && attempt === maxConnectAttempts) {
                    let status = {};
                    try {
                      const [info, peersResp] = await Promise.all([
                        this.lightning._makeRPCRequest('getinfo', []).catch(() => ({})),
                        this.lightning._makeRPCRequest('listpeers', []).catch(() => ({ peers: [] }))
                      ]);
                      const peers = peersResp.peers || [];
                      const idlePeers = peers.filter(p => p.connected && p.num_channels === 0 && p.id !== resolvedPeerId);
                      let idleDisconnected = 0;
                      for (const p of idlePeers) {
                        try {
                          await this.lightning._makeRPCRequest('disconnect', [p.id]);
                          idleDisconnected++;
                        } catch (_) {}
                      }
                      status = { getinfo: info, peerCount: peers.length, idleDisconnected };
                      if (idlePeers.length > 0) {
                        await new Promise(r => setTimeout(r, 2000));
                        try {
                          await this.lightning.connectTo(connectString);
                          lastConnectErr = null;
                          break;
                        } catch (retryErr) {
                          lastConnectErr = retryErr;
                        }
                      }
                    } catch (diagErr) {
                      status.diagnosticError = diagErr && diagErr.message ? diagErr.message : String(diagErr);
                    }
                    if (lastConnectErr) {
                      const detail = lastConnectErr && lastConnectErr.message ? lastConnectErr.message : String(lastConnectErr);
                      let hint = 'Disconnected idle peers and retried. Restart the Lightning node or check ulimit -n if this persists.';
                      if (/Unsupported feature|feature 44|WIRE_WARNING|peer_disconnected/i.test(detail)) {
                        hint = 'The remote node does not support BOLT 9 feature 44 (channel_type). Upgrade the remote Lightning node (e.g. LND, CLN, Eclair) to a version that supports it (2021+).';
                      }
                      return res.status(400).json({
                        error: 'Failed to connect to peer',
                        detail,
                        status,
                        hint
                      });
                    }
                    break;
                  }
                  let hint;
                  if (/Unsupported feature|feature 44|WIRE_WARNING|peer_disconnected/i.test(msg)) {
                    hint = 'The remote node does not support BOLT 9 feature 44 (channel_type). Upgrade the remote Lightning node to a version that supports it (2021+).';
                  }
                  return res.status(400).json({
                    error: 'Failed to connect to peer',
                    detail: msg,
                    ...(hint ? { hint } : {})
                  });
                }
              }
            }
            const bitcoin = this._getBitcoinService();
            const isRegtest = bitcoin && (bitcoin.settings && bitcoin.settings.network) === 'regtest';
            const channelOptions = isRegtest ? { minconf: 0, feerate: '253perkw' } : {};
            // Fetch listfunds and pass explicit utxos to fundchannel; bypasses "0 available UTXOs" when
            // CLN's internal UTXO selection fails (e.g. bitcoind view mismatch on regtest).
            try {
              const funds = await this._serializedLightningRpc(() =>
                this.lightning._makeRPCRequest('listfunds', [], 60000)
              ).catch(() => ({ outputs: [], channels: [] }));
              const outputs = Array.isArray(funds.outputs) ? funds.outputs : [];
              const spendable = outputs.filter(
                (o) => String(o.status || '').toLowerCase() !== 'spent' && !o.reserved
              );
              if (spendable.length > 0) {
                channelOptions.utxos = spendable.map((o) => `${o.txid}:${o.output}`);
              }
            } catch (_) {}
            const result = await this._serializedLightningRpc(() =>
              this.lightning.createChannel(resolvedPeerId, String(amountSats), pushMsat, channelOptions)
            );
            return res.status(200).json({ channel: result });
          }
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          let hint;
          if (/Unsupported feature|feature 44|WIRE_WARNING|peer_disconnected/i.test(msg)) {
            hint = 'The remote node does not support BOLT 9 feature 44 (channel_type). Upgrade the remote Lightning node to a version that supports it (2021+).';
          }
          return res.status(500).json({
            error: msg,
            ...(hint ? { hint } : {})
          });
        }
        return res.status(400).json({ error: 'Unknown Lightning mutation path' });
      });
    }

    return res.status(503).json({
      available: false,
      status: 'UNAVAILABLE',
      service: 'lightning',
      path: pathName,
      message: 'Lightning runs automatically with regtest.'
    });
  }

  async startBeacon () {
    const beaconConfig = this.settings.beacon || {};
    if (beaconConfig.enable === false) return this;

    const bitcoin = this._getBitcoinService();
    if (!bitcoin) {
      console.warn('[HUB:BEACON] Skipping beacon start: Bitcoin service unavailable.');
      return this;
    }

    if (beaconConfig.regtestOnly === true && bitcoin.network !== 'regtest') {
      console.log(`[HUB:BEACON] Skipping beacon start for non-regtest network: ${bitcoin.network}`);
      return this;
    }

    if (typeof bitcoin._isBitcoindOnline === 'function') {
      const online = await bitcoin._isBitcoindOnline().catch(() => false);
      if (!online) {
        console.log('[HUB:BEACON] Bitcoin RPC not ready yet; deferring beacon start.');
        return this;
      }
    }

    // Fail closed when beacon/sidechain stores were written for another Bitcoin network.
    try {
      const guard = await beaconNetworkGuard.ensureBeaconNetworkBinding(
        this.fs,
        bitcoin.network,
        {
          allowReset: beaconConfig.resetNetworkStores === true,
          includeSidechainState: beaconConfig.resetIncludeSidechainState !== false
        }
      );
      if (!guard.ok) {
        console.error('[HUB:BEACON] Network guard blocked start:', guard.error || guard.check);
        this._beaconNetworkGuard = guard;
        this.emit('warning', {
          type: 'BeaconNetworkMismatch',
          check: guard.check,
          message: guard.error
        });
        return this;
      }
      if (guard.reset) {
        console.warn(
          '[HUB:BEACON] Cleared L1-tied stores for network rebind:',
          (guard.reset.cleared || []).join(', ')
        );
        this._sidechainState = null;
      }
      this._beaconNetworkGuard = guard;
    } catch (err) {
      console.error('[HUB:BEACON] Network guard failed:', err && err.message ? err.message : err);
      return this;
    }

    const isRegtest = bitcoin.network === 'regtest';
    const interval = isRegtest ? Number(beaconConfig.interval || 600000) : 0;

    if (!this.beacon) {
      this.beacon = new Beacon({
        name: 'HUB:BEACON',
        debug: !!this.settings.debug,
        interval,
        regtest: isRegtest
      });
    } else {
      this.beacon.settings.interval = interval;
      this.beacon.settings.regtest = isRegtest;
    }

    this.beacon.bitcoin = bitcoin;
    const _fedVals = this._distributedFederationValidatorsFromEnv();
    const _fedThrRaw = this._distributedFederationThresholdEffective();
    this.beacon.attach({
      fs: this.fs,
      key: this._cosignerKey,
      federationValidators: _fedVals,
      federationThreshold: _fedVals.length ? _fedThrRaw : Math.max(1, _fedThrRaw),
      federationSignatureScheme: this._distributedFederationSignatureSchemeEffective(),
      federationWitnessFailClosed: this._federationWitnessFailClosedEffective(),
      // Every federation validator observes L1 tips locally (incl. regtest).
      followBlocks: _fedVals.length > 0,
      getSidechainSnapshotForEpoch: () => this._getSidechainSnapshotForBeacon(),
      getContractsSnapshotForEpoch: () => this._getContractsSnapshotForBeacon()
    });

    this.beacon.on('epoch', (epochPayload) => {
      try {
        // Store beacon in private state only (not in global state) — balance/blockHash are sensitive.
        this._beaconEpochState = {
          status: 'RUNNING',
          interval: this.beacon.settings.regtest !== false ? Number(beaconConfig.interval || 600000) : 0,
          clock: Number(epochPayload && epochPayload.clock ? epochPayload.clock : 0),
          lastBlockHash: epochPayload && epochPayload.blockHash ? epochPayload.blockHash : null,
          height: epochPayload && Number.isFinite(epochPayload.height) ? epochPayload.height : null,
          balance: epochPayload && Number.isFinite(epochPayload.balance) ? epochPayload.balance : 0,
          balanceSats: epochPayload && Number.isFinite(epochPayload.balanceSats) ? epochPayload.balanceSats : 0,
          updatedAt: new Date().toISOString()
        };
        const bc = epochPayload && epochPayload.clock != null ? Number(epochPayload.clock) : NaN;
        if (Number.isFinite(bc) && this._sidechainState) {
          const dig = sidechainState.stateDigest(this._sidechainState);
          const want = epochPayload.sidechain && epochPayload.sidechain.stateDigest;
          if (want && want !== dig) {
            console.warn('[HUB:SIDECHAIN] Epoch sidechain digest mismatch vs hub state; snapshot uses in-memory STATE');
          }
          sidechainState.saveSnapshotForBeaconClockSync(this.fs, bc, this._sidechainState);
          try {
            sidechainState.sealJournalThroughSidechainClockSync(
              this.fs,
              Number(this._sidechainState.clock) || 0,
              bc
            );
          } catch (e) {
            console.warn('[HUB:SIDECHAIN] Journal seal failed:', e && e.message ? e.message : e);
          }
          if (this.fs && typeof this.fs.synchronize === 'function') {
            this.fs.synchronize().catch((e) => {
              console.warn('[HUB:SIDECHAIN] Filesystem synchronize after snapshot failed:', e && e.message ? e.message : e);
            });
          }
        }
      } catch (e) {
        console.warn('[HUB:BEACON] Failed to store epoch metadata:', e && e.message ? e.message : e);
      }
    });

    this.beacon.on('error', (err) => {
      console.error('[HUB:BEACON] Error:', err && err.message ? err.message : err);
    });

    this.beacon.on('reorg', (info) => {
      this._beaconReorgChain = this._beaconReorgChain
        .then(() => this._handleBeaconReorgForSidechain(info))
        .then(() => {
          try {
            this._refreshChainState('beacon-reorg');
          } catch (e) {
            console.warn('[HUB:BEACON] Failed to refresh chain after reorg:', e && e.message ? e.message : e);
          }
        })
        .catch((e) => {
          console.warn('[HUB:SIDECHAIN] Reorg handling failed:', e && e.message ? e.message : e);
        });
    });

    this.beacon.on('federation:sign-request', (signRequest) => {
      try {
        this._broadcastFederationSignMessage(signRequest);
        console.log(
          '[HUB:BEACON] Federation sign request pending:',
          signRequest && signRequest.commitmentDigest
            ? String(signRequest.commitmentDigest).slice(0, 16) + '…'
            : '?'
        );
        // Local validator already contributed its Schnorr in createRound; still
        // re-sign/finalize if the round was adopted without a local witness.
        Promise.resolve()
          .then(() => this._maybeAutoSignFederationEpoch(signRequest))
          .catch((e) => {
            console.warn('[HUB:BEACON] local auto-sign failed:', e && e.message ? e.message : e);
          });
      } catch (e) {
        console.warn('[HUB:BEACON] federation:sign-request broadcast failed:', e && e.message ? e.message : e);
      }
    });

    await this.beacon.start();
    await this._reconcileSidechainToBeaconTip();

    // Refresh ARC spend overlays for the bound Bitcoin network, then ensure the
    // native Beacon CONTRACT_PUBLISH / ADR-001 namespace is registered.
    try {
      await this._reEnrichAcceptedTrackedContracts();
    } catch (err) {
      console.warn(
        '[HUB:BEACON] Accepted ARC re-enrich failed:',
        err && err.message ? err.message : err
      );
    }
    try {
      await this._ensureBeaconNativeContract();
    } catch (err) {
      console.warn(
        '[HUB:BEACON] Native Beacon contract ensure failed:',
        err && err.message ? err.message : err
      );
    }
    try {
      this._beaconAuthorityUnity = this._assertBeaconVaultSpendUnity();
      if (this._beaconAuthorityUnity && this._beaconAuthorityUnity.ok === false) {
        console.warn(
          '[HUB:BEACON] Authority spendAddress mismatch:',
          this._beaconAuthorityUnity.message || this._beaconAuthorityUnity
        );
      }
    } catch (err) {
      console.warn(
        '[HUB:BEACON] Authority unity check failed:',
        err && err.message ? err.message : err
      );
    }

    const modeDesc = isRegtest ? `${this.beacon.settings.interval}ms interval` : '1 event per block';
    console.log(`[HUB:BEACON] Started (${modeDesc}) on ${bitcoin.network}.`);
    return this;
  }

  _recordManagedBitcoindPid () {
    const child = this.bitcoin && this.bitcoin._nodeProcess;
    this._bitcoindPid = (child && child.pid) ? child.pid : null;
  }

  async _startBitcoinServiceWithTimeout () {
    if (!this.bitcoin) return { started: false, reason: 'disabled' };

    const timeoutMs = Math.max(3000, Math.min(60000, Number(this.settings.bitcoin.startTimeoutMs || 10000)));
    let settled = false;

    const startOnce = async () => {
      await this.bitcoin.start();
      await this._collectBitcoinStatus({ force: true });
      this._recordManagedBitcoindPid();
      return { started: true };
    };

    const startPromise = (async () => {
      try {
        const ok = await startOnce();
        settled = true;
        return ok;
      } catch (bitcoinStartError) {
        const msg = bitcoinStartError && bitcoinStartError.message ? bitcoinStartError.message : String(bitcoinStartError);
        const canAttach = this.bitcoin && this.bitcoin.settings &&
          this.bitcoin.settings.managed !== false &&
          isManagedBitcoinSpawnEarlyExit(bitcoinStartError);
        if (canAttach && this.bitcoin && this.bitcoin.settings) {
          console.warn('[HUB] Managed bitcoind spawn failed; attaching to existing RPC if the datadir is live:', msg);
          this.bitcoin.settings.managed = false;
          try {
            const ok = await startOnce();
            settled = true;
            return ok;
          } catch (attachError) {
            const attachMsg = attachError && attachError.message ? attachError.message : String(attachError);
            settled = true;
            console.warn('[HUB] Bitcoin attach after spawn failure also failed:', attachMsg);
            this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({ available: false, status: 'ERROR', message: attachMsg });
            return { started: false, reason: attachMsg };
          }
        }
        settled = true;
        console.warn('[HUB] Bitcoin service failed to start:', msg);
        this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({ available: false, status: 'ERROR', message: msg });
        return { started: false, reason: msg };
      }
    })();

    const timeoutPromise = new Promise((resolve) => {
      setTimeout(() => resolve({ started: false, timedOut: true }), timeoutMs);
    });

    const result = await Promise.race([startPromise, timeoutPromise]);
    if (result && result.timedOut && !settled) {
      console.warn(`[HUB] Bitcoin did not become ready within ${timeoutMs}ms.`);
    }
    return result;
  }

  /**
   * Managed regtest bitcoind can refuse to boot if `regtest/settings.json` is malformed
   * after an unclean shutdown. Detect and quarantine the file before startup so the node
   * can recreate defaults.
   * @returns {void}
   */
  _repairManagedRegtestSettingsJsonIfCorrupt () {
    try {
      if (!this.bitcoin || !this.settings || !this.settings.bitcoin) return;
      if (this.settings.bitcoin.managed !== true) return;
      if (this.settings.bitcoin.network !== 'regtest') return;

      const datadirRaw = this.settings.bitcoin.datadir || './stores/bitcoin-regtest';
      const datadir = resolveStorePath(datadirRaw);
      const settingsPath = path.join(datadir, 'regtest', 'settings.json');
      if (!fs.existsSync(settingsPath)) return;

      const raw = fs.readFileSync(settingsPath, 'utf8');
      if (!raw || !raw.trim()) {
        fs.unlinkSync(settingsPath);
        console.warn('[HUB] Removed empty Bitcoin settings file:', settingsPath);
        return;
      }

      try {
        JSON.parse(raw);
      } catch (parseError) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = `${settingsPath}.corrupt-${stamp}.bak`;
        fs.renameSync(settingsPath, backupPath);
        console.warn('[HUB] Quarantined corrupt Bitcoin settings JSON:', settingsPath, '->', backupPath);
      }
    } catch (repairError) {
      console.warn(
        '[HUB] Could not preflight-repair managed regtest settings.json:',
        repairError && repairError.message ? repairError.message : repairError
      );
    }
  }

  async _startLightningServiceIfEnabled () {
    const bitcoin = this._getBitcoinService();
    if (!bitcoin || (bitcoin.settings && bitcoin.settings.network) !== 'regtest') {
      console.log('[HUB:LIGHTNING] Skipping Lightning: requires regtest Bitcoin.');
      return;
    }

    if (this.settings.lightning && this.settings.lightning.stub === true) {
      return;
    }

    const lightningManaged = shouldStartManagedLightning(this.settings);
    const socketPath = this.settings.lightning && this.settings.lightning.socketPath;

    try {
      if (lightningManaged) {
        applyManagedNodeBinariesToProcessEnv();
        if (!lightningdAvailable() && !lightningdOnPath()) {
          console.warn('[HUB:LIGHTNING] lightningd not installed; managed Lightning not started.');
          return;
        }
        const btcSettings = bitcoin.settings || {};
        const btcDatadirRaw = btcSettings.datadir || './stores/bitcoin-regtest';
        const btcDatadir = path.isAbsolute(btcDatadirRaw)
          ? btcDatadirRaw
          : path.resolve(hubStoreRoot(), btcDatadirRaw);
        const rpcport = Number(btcSettings.rpcport || 18443);
        const username = btcSettings.username || '';
        const password = btcSettings.password || '';

        if (!username || !password) {
          console.warn('[HUB:LIGHTNING] Bitcoin RPC credentials not available; Lightning not started.');
          return;
        }

        const lnDatadir = (this.settings.lightning && this.settings.lightning.datadir)
          ? this.settings.lightning.datadir
          : path.resolve(hubStoreRoot(), './stores/lightning/hub');

        const lnPortRaw = this.settings.lightning && this.settings.lightning.port;
        const lnPort = lnPortRaw != null && String(lnPortRaw).trim() !== '' ? Number(lnPortRaw) : null;

        this.lightning = new Lightning({
          managed: true,
          network: 'regtest',
          datadir: lnDatadir,
          hostname: '0.0.0.0',
          ...(Number.isFinite(lnPort) ? { port: lnPort } : {}),
          debug: !!this.settings.debug,
          bitcoin: {
            host: btcSettings.host || '127.0.0.1',
            rpcport,
            rpcuser: username,
            rpcpassword: password,
            datadir: btcDatadir
          },
          disablePlugins: ['cln-grpc']
        });
      } else if (socketPath && typeof socketPath === 'string' && socketPath.trim()) {
        const fullPath = path.resolve(socketPath.trim());
        this.lightning = new Lightning({
          managed: false,
          network: 'regtest',
          datadir: path.dirname(fullPath),
          socket: path.basename(fullPath),
          debug: !!this.settings.debug
        });
      } else {
        return;
      }

      this.lightning.on('debug', (...args) => {
        if (!this.settings.debug) return;
        console.log('[LIGHTNING]', '[DEBUG]', ...args);
      });
      this.lightning.on('error', (err) => console.error('[LIGHTNING]', '[ERROR]', err && err.message ? err.message : err));

      await this.lightning.start();
      console.log('[HUB:LIGHTNING] Lightning node started.', lightningManaged ? '(managed)' : '(external)');
    } catch (err) {
      console.warn('[HUB:LIGHTNING] Failed to start Lightning:', err && err.message ? err.message : err);
      this.lightning = null;
    }
  }

  /**
   * Start the instance.
   * @returns {Hub} Instance of the {@link Hub}.
   */

  async _startPhase_diagnostics () {
      // Listen for agent errors
      this.agent.on('error', (err) => {
        const msg = err && err.message ? err.message : String(err || '');
        if (msg.includes('Failed to save peer registry: Database is not open')) {
          // Recover quietly: this can happen during edge close/open races.
          // Re-open/refresh the registry handle for subsequent writes.
          if (this.agent && typeof this.agent._loadPeerRegistry === 'function') {
            this.agent._loadPeerRegistry().catch(() => {});
          }
          if (this.settings.debug) {
            console.debug('[HUB:AGENT:DEBUG] Peer registry transiently unavailable; reloading handle.');
          }
          return;
        }
        console.error('[HUB:AGENT:ERROR]', err && err.stack ? err.stack : err);
      });

      if (this.settings.debug) {
        this.agent.on('debug', (line) => {
          const text = line && line.stack ? line.stack : String(line == null ? '' : line);
          console.debug('[HUB:AGENT:DEBUG]', text.length > 2000 ? `${text.slice(0, 2000)}…` : text);
        });
      }

      // Directed onion (P2P_FORWARD) — TCP Peer only; never WS-flood outer frames.
      this.agent.on('onion:sent', (ev) => {
        console.log('[HUB] onion:sent', ev && ev.firstHop, 'hops=', ev && ev.pathLength);
      });
      this.agent.on('onion:peel', (ev) => {
        if (this.settings.debug) {
          console.debug('[HUB] onion:peel', 'ttl=', ev && ev.ttl, 'from=', ev && ev.origin);
        }
      });
      this.agent.on('onion:forward', (ev) => {
        console.log('[HUB] onion:forward', '→', ev && ev.nextHop, 'ttl=', ev && ev.ttl);
      });
      this.agent.on('onion:undeliverable', (ev) => {
        console.warn('[HUB] onion:undeliverable', ev && ev.reason, ev && (ev.nextPeer || ev.path));
      });

      // Listen for HTTP server errors
      this.http.on('error', (err) => {
        console.error('[HUB:HTTP:ERROR]', err && err.stack ? err.stack : err);
      });
  }

  async _startPhase_filesystem () {
      await this.fs.start();
      await this._bootstrapFederationFilesystem();
      if (this.chain && typeof this.chain.start === 'function') {
        await this.chain.start();
      }
      this._issueStartupAdminToken();
  }

  /**
   * Sign the admin token while the store is still unconfigured. `scripts/hub.js`
   * turns this on and writes the operator copy; setup later returns the same token.
   */
  _issueStartupAdminToken () {
    const flag = String(process.env.FABRIC_HUB_STARTUP_ADMIN_TOKEN || '').trim().toLowerCase();
    if (flag !== '1' && flag !== 'true') return;
    if (!this.setup || typeof this.setup.issueStartupAdminToken !== 'function') return;
    try {
      const issued = this.setup.issueStartupAdminToken();
      if (issued && issued.token) this.emit('startup-admin-token', issued);
    } catch (err) {
      console.warn('[HUB] [SETUP] Startup admin token was not created:', err && err.message ? err.message : err);
    }
  }

  async _startPhase_bitcoin () {
      applyManagedNodeBinariesToProcessEnv();
      if (this.bitcoin) {
        const setupStatus = this.setup && typeof this.setup.getSetupStatus === 'function'
          ? this.setup.getSetupStatus()
          : { configured: true, needsSetup: false };
        if (setupStatus.needsSetup && !setupStatus.configured) {
          console.warn('[HUB] First-time setup is pending; deferring Bitcoin until onboarding writes stores/hub.');
          this._bitcoinDeferred = true;
          this._state.content.services = this._state.content.services || {};
          this._state.content.services.bitcoin = this._state.content.services.bitcoin || {};
          this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({
            available: false,
            status: 'DEFERRED',
            message: 'Waiting for first-time setup. Wiping stores/hub restarts that flow; Bitcoin starts after Complete Setup.'
          });
          return;
        }
        const managed = this.settings.bitcoin && this.settings.bitcoin.managed !== false;
        if (managed && !bitcoindAvailable()) {
          console.warn('[HUB] bitcoind not installed; deferring Bitcoin until first-time setup downloads binaries.');
          this._bitcoinDeferred = true;
          this._state.content.services.bitcoin = this._state.content.services.bitcoin || {};
          this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({
            available: false,
            status: 'DEFERRED',
            message: 'Bitcoin Core is not installed yet. First-time setup downloads bitcoind for this platform into binaries/.'
          });
          return;
        }
        if (this.settings.debug) {
          this.bitcoin.on('debug', (...args) => {
            const text = args.map((a) => (a && a.stack) ? a.stack : String(a)).join(' ');
            console.log('[BITCOIN]', '[DEBUG]', text.length > 2000 ? `${text.slice(0, 2000)}…` : text);
          });
        }
        this.bitcoin.on('error', (...error) => console.error('[BITCOIN]', '[ERROR]', ...error));
        this.bitcoin.on('log', (...log) => console.log('[BITCOIN]', ...log));
        this.bitcoin.on('warning', (...warning) => console.warn('[BITCOIN]', '[WARNING]', ...warning));
        // Core's payload can carry the whole block; queue only what the handler reads.
        this.bitcoin.on('block', (payload = {}) => {
          // Stamp arrival before the serial queue so relay telemetry sees ZMQ time.
          this._getBlockRelay().onLocalBlock(payload).catch((err) => {
            console.warn('[HUB:BLOCKRELAY] local block:', err && err.message ? err.message : err);
          });
          this._bitcoinBlockQueue.push({
            tip: payload.tip,
            height: payload.height,
            supply: payload.supply
          });
        });
        this.bitcoin.on('transaction', this._handleBitcoinTransactionUpdate.bind(this));
        // Full raw blocks as purchasable documents: opt-in, multiplies mainnet storage.
        const rawBlocksCfg = this.settings.bitcoin && this.settings.bitcoin.documentRawBlocks;
        if (rawBlocksCfg === true || rawBlocksCfg === 1 || rawBlocksCfg === '1' || rawBlocksCfg === 'true') {
          this.bitcoin.on('rawBlock', (payload) => {
            this._ensureBitcoinRawBlockDocument(payload).catch((err) => {
              console.warn('[HUB:BITCOIN] raw block document failed:', err && err.message ? err.message : err);
            });
          });
        }
        this._state.content.services.bitcoin = this._state.content.services.bitcoin || {};
        this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({ available: false, status: 'STARTING', message: 'Starting Bitcoin...' });
        this._repairManagedRegtestSettingsJsonIfCorrupt();
        this._routeSlowBitcoinRPC(this.bitcoin);
        console.log('[HUB] Starting Bitcoin (blocking until ready or timeout)...');
        const result = await this._startBitcoinServiceWithTimeout();
        if (result && result.started) {
          console.log('[HUB] Bitcoin service ready.');
          await this.startBeacon();
          await this._startLightningServiceIfEnabled();
        } else {
          const msg = result && result.timedOut
            ? `Bitcoin did not become ready within ${this.settings.bitcoin.startTimeoutMs || 15000}ms.`
            : (result && result.reason ? result.reason : 'Bitcoin failed to start.');
          this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic({ available: false, status: 'ERROR', message: msg });
          throw new Error(`[HUB] Bitcoin startup required but failed: ${msg}`);
        }
      }
  }

  async _startPhase_services () {
      if (this.payjoin && this.settings.payjoin && this.settings.payjoin.enable !== false) {
        this.payjoin.attach({
          fs: this.fs,
          bitcoin: this._getBitcoinService(),
          key: this._rootKey,
          isOwnedAddress: (address) => this._hubWalletOwnsAddress(address),
          walletRpc: this._getBitcoinService() ? (method, params) => this._hubWalletRpc(method, params) : null
        });
        // Ids and statuses only: session and send details stay behind the admin token.
        this.payjoin.on('session', (view) => this._broadcastPayjoinUpdate('session', view));
        this.payjoin.on('send', (view) => this._broadcastPayjoinUpdate('send', view));
        await this.payjoin.start();
      }

      if (this.coinjoin && !(this.settings.coinjoin && this.settings.coinjoin.enable === false)) {
        this.coinjoin.attach({
          fs: this.fs,
          bitcoin: this._getBitcoinService(),
          key: this._rootKey,
          publish: (body, opts) => this._publishCoinjoinMessage(body, opts)
        });
        this.coinjoin.on('warning', (msg) => console.warn('[HUB]', msg));
        await this.coinjoin.start();
      }

      if (this.federations && !(this.settings.namedFederations && this.settings.namedFederations.enable === false)) {
        this.federations.attach({
          fs: this.fs,
          key: this._cosignerKey,
          publish: (body) => this._publishContractMessage(body, this._cosignerKey, 'FEDERATION'),
          relay: (message) => this.agent.relayFrom('_hub', message),
          deliver: async (url, fabric) => {
            const target = new URL(`${String(url).replace(/\/+$/, '')}/services/federations/messages`);
            if (isPrivateHost(target.hostname) && !this._federationPrivateDeliveryAllowed()) {
              throw new Error(`refusing to post to private host ${target.hostname}`);
            }
            const res = await fetch(target.href, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ fabric }),
              redirect: 'error',
              signal: AbortSignal.timeout(15000)
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          },
          rpc: (method, params) => {
            const bitcoin = this._getBitcoinService();
            if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') throw new Error('Bitcoin is not available');
            return bitcoin._makeRPCRequest(method, params);
          },
          walletSend: (opts) => this._hubWalletSend(opts)
        });
        this.federations.on('warning', (msg) => console.warn('[HUB]', msg));
        this.federations.on('invite', (view) => console.log(`[HUB:FEDERATION] invited to ${view.name} (${view.id.slice(0, 12)}…, ${view.threshold}-of-${view.validators.length})`));
        this.federations.on('withdrawal', (ev) => console.log(`[HUB:FEDERATION] withdrawal ${ev.requestId.slice(0, 12)}… waits for approval in ${ev.federationId.slice(0, 12)}…`));
        await this.federations.start();
        try {
          const policy = this._getDistributedFederationPolicyForImport();
          if (policy) await this.federations.importPolicy(policy);
        } catch (err) {
          console.warn('[HUB:FEDERATION] policy import skipped:', err && err.message ? err.message : err);
        }
      }

      if (this.documentContracts) {
        this.documentContracts.attach({
          fs: this.fs,
          key: this._fabricKey,
          relay: (message) => {
            if (this.agent && typeof this.agent.relayFrom === 'function') this.agent.relayFrom('_hub', message);
          }
        });
        this.documentContracts.on('warning', (msg) => console.warn('[HUB]', msg));
        this.documentContracts.on('revision', (ev) => {
          Promise.resolve(this._onDocumentContractChanged(ev && ev.contractId)).catch(() => {});
        });
        this.documentContracts.on('contract', (ev) => {
          Promise.resolve(this._onDocumentContractChanged(ev && ev.contractId)).catch(() => {});
        });
        try {
          await this.documentContracts.start();
        } catch (err) {
          console.warn('[HUB:DOCUMENTS] document contracts failed to load:', err && err.message ? err.message : err);
        }
      }

      if (this.email) {
        await this.email.start();
      }

      if (this.peering && this.settings.peering && this.settings.peering.enable !== false) {
        this.peering.attach({
          key: this._fabricKey,
          hub: this
        });
        this._wireHttpOptionsContract();
      }
  }

  async _startPhase_state () {
      // Load prior state
      const file = this.fs.readFile('STATE');
      let state = null;
      if (file && file.length > hubHeapBounds.MAX_HUB_STATE_BYTES) {
        console.warn('[HUB] STATE snapshot is', file.length, 'bytes (limit', hubHeapBounds.MAX_HUB_STATE_BYTES, '); skipping in-memory restore. Message files under messages/ still load a window.');
      } else if (file) {
        try {
          state = parseFilesystemJson(file);
        } catch (parseErr) {
          console.warn('[HUB] STATE snapshot parse failed:', parseErr && parseErr.message ? parseErr.message : parseErr);
        }
      }

      // Assign properties
      if (state && typeof state === 'object') {
        Object.assign(this._state.content, state);
      }
      this._ensureResourceCollections();

      // Migrate to Fabric chain shape: chain.tree, chain.genesis. Messages stay at top level (collections.messages).
      this._state.content.chain = this._state.content.chain || {};
      if (this._state.content.fabricMessageTree && !this._state.content.chain.tree) {
        this._state.content.chain.tree = this._state.content.fabricMessageTree;
        delete this._state.content.fabricMessageTree;
      }
      if (this._state.content.genesisMessage != null && this._state.content.chain.genesis == null) {
        this._state.content.chain.genesis = this._state.content.genesisMessage;
        delete this._state.content.genesisMessage;
      }
      // Migrate chain.messages (object of full messages) -> collections.messages. chain.messages stays as array of IDs.
      if (this._state.content.chain?.messages && typeof this._state.content.chain.messages === 'object' && !Array.isArray(this._state.content.chain.messages)) {
        if (!this._state.content.collections) this._state.content.collections = {};
        if (!this._state.content.collections.messages || Object.keys(this._state.content.collections.messages).length === 0) {
          this._state.content.collections.messages = this._state.content.chain.messages;
        }
        this._state.content.chain.messages = Object.values(this._state.content.collections.messages)
          .filter((m) => m && m.id)
          .sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0))
          .map((m) => m.id);
      }
      // Migrate merkle -> chain (legacy)
      if (this._state.content.merkle && !this._state.content.chain.id) {
        this._state.content.chain = Object.assign({}, this._state.content.chain, this._state.content.merkle);
        if (this._state.content.chain.fabricMessageTree) {
          this._state.content.chain.tree = this._state.content.chain.tree || this._state.content.chain.fabricMessageTree;
          delete this._state.content.chain.fabricMessageTree;
        }
        delete this._state.content.merkle;
      }
      if (this._state.content.collections?.merkle && !this._state.content.collections.chain) {
        const tree = this._state.content.chain?.tree || { leaves: 0, root: null };
        this._state.content.collections.chain = {};
        for (const [k, v] of Object.entries(this._state.content.collections.merkle)) {
          this._state.content.collections.chain[k] = v && typeof v === 'object'
            ? Object.assign({}, v, { tree: v.tree || v.fabricMessageTree || tree })
            : v;
        }
        if (this._state.content.collections.chain) {
          for (const entry of Object.values(this._state.content.collections.chain)) {
            if (entry && entry.fabricMessageTree) delete entry.fabricMessageTree;
          }
        }
        delete this._state.content.collections.merkle;
      }

      this._capHeapCollections();
      const restoredMessages = this._getCollectionMap('messages');
      if (!restoredMessages || Object.keys(restoredMessages).length === 0) {
        this._loadRecentFabricMessagesFromDisk();
        this._capHeapCollections();
      }
      this._hydrateBitcoinBlockTipsFromLog();

      // Sanitize services on restore — only public info in global state
      this._state.content.services = this._state.content.services || {};
      if (this._state.content.services.bitcoin && this._state.content.services.bitcoin.status) {
        this._state.content.services.bitcoin.status = this._sanitizeBitcoinStatusForPublic(this._state.content.services.bitcoin.status);
      }
      if (this._state.content.services.bitcoin) {
        delete this._state.content.services.bitcoin.balance;
        delete this._state.content.services.bitcoin.beacon;
      }
      if (this._state.content.services.payjoin && this._state.content.services.payjoin.merkle !== undefined) {
        delete this._state.content.services.payjoin.merkle;
      }

      if (this._state.content.collections && this._state.content.collections.chain) {
        for (const entry of Object.values(this._state.content.collections.chain)) {
          if (entry && entry.roots && Object.prototype.hasOwnProperty.call(entry.roots, 'bundles')) {
            delete entry.roots.bundles;
          }
        }
      }

      this._state.content.services = this._state.content.services || {};
      this._state.content.services.payjoin = this._state.content.services.payjoin || { available: false, sessions: 0 };
      if (this.email) {
        const mode = typeof this.email.getTransportMode === 'function' ? this.email.getTransportMode() : null;
        this._state.content.services.email = {
          enabled: true,
          configured: !!mode,
          transport: mode
        };
      } else {
        this._state.content.services.email = { enabled: false, configured: false, transport: null };
      }

      // Seed _state.documents from restored collections so ListDocuments has the index
      try {
        this._state.documents = this._state.documents || {};
        const collections = this._state && this._state.content && this._state.content.collections;
        const publishedDocs = collections && collections.documents;
        if (publishedDocs && typeof publishedDocs === 'object') {
          for (const id of Object.keys(publishedDocs)) {
            const entry = publishedDocs[id];
            if (!entry || typeof entry !== 'object') continue;
            if (!this._state.documents[id]) {
              this._state.documents[id] = {
                id: entry.id || id,
                sha256: entry.sha256 || id,
                name: entry.name,
                mime: entry.mime,
                size: entry.size,
                created: entry.created,
                published: entry.published,
                lineage: entry.lineage || entry.id || id,
                parent: entry.parent || null,
                revision: entry.revision || 1,
                edited: entry.edited || entry.created || null,
                ...(entry.contractId ? { contractId: entry.contractId } : {}),
                ...(entry.bitcoinHeight != null && Number.isFinite(Number(entry.bitcoinHeight))
                  ? { bitcoinHeight: Math.round(Number(entry.bitcoinHeight)) }
                  : {}),
                ...(entry.bitcoinBlockHash ? { bitcoinBlockHash: String(entry.bitcoinBlockHash) } : {}),
                ...(entry.bitcoinTxid ? { bitcoinTxid: String(entry.bitcoinTxid) } : {})
              };
            }
          }
        }
      } catch (err) {
        console.error('[HUB] Failed to seed documents index from content store:', err);
      }

      if (this.market && !(this.settings.market && this.settings.market.enable === false)) {
        this.market.attach({ hub: this, fs: this.fs, key: this._fabricKey });
        await this.market.start();
      }
      this._loadWatchtower();

      if (this.challenge && this.settings.challenge && this.settings.challenge.enable !== false) {
        this.challenge.attach({ hub: this, fs: this.fs, book: this.market ? this.market.book : null, key: this._fabricKey });
        await this.challenge.start();
        if (this._state.content.services) {
          const caps = this.challenge.getCapabilities();
          this._state.content.services.challenge = {
            available: !!caps.available,
            count: Number(caps.count) || 0
          };
        }
      }

      await this._ensureGenesisMessage();

      // Contract deploy
      console.debug('[HUB]', 'Contract ID:', this.contract.id);
      console.debug('[HUB]', 'Contract State:', this.contract.state);

      // TODO: retrieve contract ID, add to local state
      this.contract.deploy();
      this.commit();

      if (this.bitcoin) {
        try {
          const st = await this._collectBitcoinStatus({ force: true });
          await this._syncPrunedBitcoinIndexDocuments(st);
        } catch (e) {
          console.warn('[HUB:BITCOIN] startup prune inventory sync:', e && e.message ? e.message : e);
        }
      }
  }

  async _startPhase_shell () {
      // Load HTML document from disk to serve from memory
      try {
        this.applicationString = fs.readFileSync(path.join(hubAssetsDir(), 'index.html')).toString('utf8');
      } catch (err) {
        console.error('[HUB]', 'Failed to load assets/index.html:', err && err.message ? err.message : err);
        this.applicationString = '<html><body><h1>hub.fabric.pub</h1><p>Application shell unavailable.</p></body></html>';
      }

      // Dev-only: embed hub mnemonic into the HTML shell so the browser can mirror node FABRIC_SEED / FABRIC_MNEMONIC.
      // Requires explicit FABRIC_DEV_PUSH_BROWSER_IDENTITY=1|true|force — never enable on an exposed host.
      const pushBrowserId = process.env.FABRIC_DEV_PUSH_BROWSER_IDENTITY;
      if (pushBrowserId === '1' || pushBrowserId === 'true' || pushBrowserId === 'force') {
        const envPhrase = process.env.FABRIC_SEED || process.env.FABRIC_MNEMONIC || '';
        const keyCfg = this.settings && this.settings.key ? this.settings.key : {};
        const settingsPhrase = keyCfg.seed || keyCfg.mnemonic || '';
        const phrase = String(envPhrase || settingsPhrase || '').trim();
        const passRaw = process.env.FABRIC_PASSPHRASE || process.env.FABRIC_DEV_BROWSER_PASSPHRASE || keyCfg.passphrase || '';
        const pass = String(passRaw || '').trim();
        if (phrase) {
          const forceFlag = pushBrowserId === 'force' ? 'window.FABRIC_DEV_BROWSER_IDENTITY="force";' : '';
          const passJs = pass
            ? `window.FABRIC_DEV_BROWSER_PASSPHRASE=${JSON.stringify(pass)};`
            : '';
          const inj = `<script>(function(){window.FABRIC_DEV_BROWSER_SEED=${JSON.stringify(phrase)};${passJs}${forceFlag}})();</script>`;
          const needle = '<script src="/bundles/browser.min.js"></script>';
          if (this.applicationString.includes(needle)) {
            this.applicationString = this.applicationString.replace(needle, `${inj}${needle}`);
            console.warn(
              '[HUB] FABRIC_DEV_PUSH_BROWSER_IDENTITY: mnemonic embedded in HTML shell. ' +
              'Local development only — do not expose this process to untrusted networks; prefer config.local.js or Identity import.'
            );
          }
        } else {
          console.warn('[HUB] FABRIC_DEV_PUSH_BROWSER_IDENTITY set but no FABRIC_SEED / FABRIC_MNEMONIC / settings.key mnemonic.');
        }
      }

      if (this.http && typeof this.http.setApplicationHtml === 'function') {
        this.http.setApplicationHtml(this.applicationString);
      } else if (this.http && this.http.settings && typeof this.http.settings === 'object') {
        this.http.settings.applicationString = this.applicationString;
      }

      // Load DEVELOPERS.md into buffer
      const devMdPath = path.resolve(__dirname, '../DEVELOPERS.md');
      try {
        this.buffers.DEVELOPERS = fs.readFileSync(devMdPath, 'utf8');
        console.log('[HUB] Loaded DEVELOPERS.md into buffer.');
      } catch (err) {
        this.buffers.DEVELOPERS = '# Not found';
        console.warn('[HUB] DEVELOPERS.md not found:', devMdPath);
      }

      // Add API route for /api/developers
  }

  async _startPhase_routes () {
      this.http._addRoute('GET', '/api/developers', (req, res) => {
        const accept = req.headers['accept'] || '';
        if (accept.includes('text/html')) {
          res.setHeader('Content-Type', 'text/html');
          res.send(`<html><body><pre>${this.buffers.DEVELOPERS.replace(/</g, '&lt;')}</pre></body></html>`);
        } else if (accept.includes('application/json')) {
          res.setHeader('Content-Type', 'application/json');
          res.send({ content: this.buffers.DEVELOPERS });
        } else {
          res.setHeader('Content-Type', 'text/plain');
          res.send(this.buffers.DEVELOPERS);
        }
      });

      this.http._addRoute('POST', '/services/rpc', this._handleHttpJsonRpcRequest.bind(this));
      this.http._addRoute('GET', '/services/operator/health', this._handleOperatorHealthRequest.bind(this));
      this.http._addRoute('GET', '/services/ui-config', this._handleHubUiConfigRequest.bind(this));

      // Bitcoin service surface:
      // - GET routes are browser-friendly (HTML shell or JSON by Accept header)
      // - POST /services/bitcoin is the compact JSON-RPC style endpoint
      // - resource paths use plural nouns
      this.http._addRoute('GET', '/services/bitcoin', this._handleBitcoinStatusRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin', this._handleBitcoinRPCRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/peers', this._handleBitcoinPeersListRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/network', this._handleBitcoinNetworkInfoRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/broadcast', this._handleBitcoinBroadcastRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/blocks', this._handleBitcoinBlocksListRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/blocks', this._handleBitcoinGenerateBlockRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/blocks/height/:height', this._handleBitcoinBlockByHeightRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/blocks/:blockhash', this._handleBitcoinBlockViewRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/transactions', this._handleBitcoinTransactionsListRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/transactions/:txhash', this._handleBitcoinTransactionViewRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/xpub/utxos', this._handleBitcoinXpubUtxosRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/xpub/utxos', this._handleBitcoinXpubUtxosRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/xpub/transactions', this._handleBitcoinXpubTransactionsRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/xpub/transactions', this._handleBitcoinXpubTransactionsRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/xpub', this._handleBitcoinXpubSummaryRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/xpub', this._handleBitcoinXpubSummaryRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/wallets', this._handleBitcoinWalletSummaryRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/wallets/:walletId', this._handleBitcoinWalletSummaryRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/addresses', this._handleBitcoinWalletAddressRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/addresses/:address/balance', this._handleBitcoinAddressBalanceRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/addresses/:address', this._handleBitcoinAddressInfoRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/wallets/:walletId/utxos', this._handleBitcoinWalletUtxosRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/wallets/:walletId/transactions', this._handleBitcoinWalletTransactionsRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/payments', this._handleBitcoinPaymentsListRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/payments', this._handleBitcoinWalletSendRequest.bind(this));
      this.http._addRoute('GET', '/payments', this._handleBitcoinPaymentsListRequest.bind(this));
      this.http._addRoute('POST', '/payments', this._handleBitcoinWalletSendRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/faucet', this._handleBitcoinFaucetRequest.bind(this));
      /* Taproot crowdfunding (2-of-2 payout + CLTV arbiter refund); see functions/crowdfundingTaproot.js */
      this.http._addRoute('GET', '/services/bitcoin/crowdfunding/campaigns/:campaignId/acp-donation-psbt', this._handleBitcoinCrowdfundingAcpDonationPsbtRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/crowdfunding/campaigns/:campaignId/payout-psbt', this._handleBitcoinCrowdfundingPayoutPsbtRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/crowdfunding/campaigns/:campaignId/payout-sign-arbiter', this._handleBitcoinCrowdfundingPayoutSignArbiterRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/crowdfunding/campaigns/:campaignId/payout-broadcast', this._handleBitcoinCrowdfundingPayoutBroadcastRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/crowdfunding/campaigns/:campaignId/refund-prepare', this._handleBitcoinCrowdfundingRefundPrepareRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/crowdfunding/campaigns/:campaignId', this._handleBitcoinCrowdfundingGetRequest.bind(this));
      this.http._addRoute('GET', '/services/bitcoin/crowdfunding/campaigns', this._handleBitcoinCrowdfundingListRequest.bind(this));
      this.http._addRoute('POST', '/services/bitcoin/crowdfunding/campaigns', this._handleBitcoinCrowdfundingCreateRequest.bind(this));
      /* Payjoin: GET capabilities; sessions collection (GET list, POST create); session item GET; proposals sub-collection POST */
      const payjoinRoutes = [
        ['GET', '/services/payjoin', this._handlePayjoinStatusRequest.bind(this)],
        ['GET', '/services/payjoin/sessions', this._handlePayjoinSessionsListRequest.bind(this)],
        ['POST', '/services/payjoin/sessions', this._handlePayjoinDepositRequest.bind(this)],
        ['GET', '/services/payjoin/sessions/:sessionId', this._handlePayjoinSessionViewRequest.bind(this)],
        ['POST', '/services/payjoin/sessions/:sessionId/proposals', this._handlePayjoinProposalSubmitRequest.bind(this)],
        ['POST', '/services/payjoin/sessions/:sessionId/contribute', this._handlePayjoinContributeRequest.bind(this)],
        ['POST', '/services/payjoin/sessions/:sessionId/acp-hub-boost', this._handlePayjoinContributeRequest.bind(this)],
        ['POST', '/services/payjoin/sessions/:sessionId/cancel', this._handlePayjoinSessionCancelRequest.bind(this)],
        ['GET', '/services/payjoin/sends', this._handlePayjoinSendsListRequest.bind(this)],
        ['POST', '/services/payjoin/sends', this._handlePayjoinSendCreateRequest.bind(this)],
        ['GET', '/services/payjoin/sends/:sendId', this._handlePayjoinSendViewRequest.bind(this)],
        ['POST', '/services/payjoin/sends/:sendId/cancel', this._handlePayjoinSendCancelRequest.bind(this)],
        ['GET', '/services/payjoin/operations', this._handlePayjoinOperationsRequest.bind(this)],
        ['GET', '/services/payjoin/v2', this._handlePayjoinV2StubRequest.bind(this)],
        ['POST', '/services/payjoin/v2', this._handlePayjoinV2StubRequest.bind(this)],
        ['GET', '/services/payjoin/v2/:resource', this._handlePayjoinV2StubRequest.bind(this)],
        ['POST', '/services/payjoin/v2/:resource', this._handlePayjoinV2StubRequest.bind(this)],
        ['GET', '/services/payjoin/mailboxes', this._handlePayjoinMailboxesListRequest.bind(this)],
        ['POST', '/services/payjoin/mailboxes', this._handlePayjoinMailboxCreateRequest.bind(this)],
        ['GET', '/services/payjoin/mailboxes/:mailboxId', this._handlePayjoinMailboxPollRequest.bind(this)],
        ['PUT', '/services/payjoin/mailboxes/:mailboxId', this._handlePayjoinMailboxEnqueueRequest.bind(this)],
        ['POST', '/services/payjoin/mailboxes/:mailboxId/delivered', this._handlePayjoinMailboxDeliveredRequest.bind(this)],
        ['POST', '/services/payjoin/mailboxes/:mailboxId/claim', this._handlePayjoinMailboxClaimRequest.bind(this)]
      ];
      for (const [method, route, handler] of payjoinRoutes) {
        this.http._addRoute(method, route, handler);
      }
      // Alternate path (same handlers) for older clients / stored BIP21 `pj=` URLs.
      for (const [method, route, handler] of payjoinRoutes) {
        const paymentsMirror = route.replace(/^\/services\/payjoin/, '/payments/payjoin');
        if (paymentsMirror !== route) this.http._addRoute(method, paymentsMirror, handler);
      }
      // Legacy paths (same handlers) — persisted proposalURL values may still reference these.
      for (const [method, route, handler] of payjoinRoutes) {
        const legacy = route.replace(/^\/services\/payjoin/, '/services/bitcoin/payjoin');
        if (legacy !== route) this.http._addRoute(method, legacy, handler);
      }
      /* Peering: Fabric P2P + WebRTC discovery; OracleAttestation over Hub identity key */
      this.http._addRoute('GET', '/services/peering', this._handlePeeringServiceRequest.bind(this));
      this.http._addRoute('GET', '/services/peering/attestation', this._handlePeeringAttestationRequest.bind(this));
      this.http._addRoute('GET', '/services/challenges', this._handleChallengeServiceRequest.bind(this));
      /* Availability market: issue (admin), commitments / responses / fraud proofs (anyone, signature-verified) */
      this.http._addRoute('POST', '/services/challenges', this._handleChallengeIssueRequest.bind(this));
      this.http._addRoute('GET', '/services/challenges/proofs', this._handleChallengeProofsRequest.bind(this));
      this.http._addRoute('POST', '/services/challenges/proofs', this._handleChallengeProofsRequest.bind(this));
      this.http._addRoute('POST', '/services/challenges/commitments', this._handleChallengeCommitRequest.bind(this));
      this.http._addRoute('POST', '/services/challenges/responses', this._handleChallengeRespondRequest.bind(this));
      this.http._addRoute('GET', '/services/challenges/:hash', this._handleChallengeIssuedRequest.bind(this));
      /* L1:L1 coinjoin market (services/coinjoin.js): offers are public; rounds, maker terms, and bonds are admin */
      const coinjoinBody = (req) => ((req && req.body && typeof req.body === 'object') ? req.body : {});
      const coinjoinRoutes = [
        ['GET', '/services/coinjoin', this._coinjoinRoute((cj) => cj.status())],
        ['GET', '/services/coinjoin/offers', this._coinjoinRoute((cj, req) => Object.assign({ type: 'CoinjoinOffers' }, cj.listOffers(req.query || {})))],
        ['POST', '/services/coinjoin/offers', this._coinjoinRoute(async (cj, req) => ({ type: 'CoinjoinMaker', maker: await cj.createOffer(coinjoinBody(req)) }), { admin: true })],
        ['GET', '/services/coinjoin/rounds', this._coinjoinRoute((cj) => ({ type: 'CoinjoinRounds', rounds: cj.listRounds() }), { admin: true })],
        ['POST', '/services/coinjoin/rounds', this._coinjoinRoute(async (cj, req) => ({ type: 'CoinjoinRound', round: await cj.startCoinjoin(coinjoinBody(req)) }), { admin: true })],
        ['GET', '/services/coinjoin/rounds/:roundId', this._coinjoinRoute((cj, req) => {
          const round = cj.roundView(req.params && req.params.roundId);
          return round ? { type: 'CoinjoinRound', round } : null;
        }, { admin: true })],
        ['GET', '/services/coinjoin/bonds', this._coinjoinRoute(async (cj) => Object.assign({ type: 'FidelityBonds' }, await cj.listFidelityBonds()), { admin: true })],
        ['POST', '/services/coinjoin/bonds', this._coinjoinRoute(async (cj, req) => ({ type: 'FidelityBond', bond: await cj.createFidelityBond(coinjoinBody(req)) }), { admin: true })],
        ['POST', '/services/coinjoin/bonds/:bondId/certificate', this._coinjoinRoute(async (cj, req) => ({
          type: 'FidelityBond',
          bond: await cj.renewBondCertificate(Object.assign({}, coinjoinBody(req), { id: req.params && req.params.bondId }))
        }), { admin: true })],
        ['POST', '/services/coinjoin/bonds/:bondId/redeem', this._coinjoinRoute(async (cj, req) => ({
          type: 'FidelityBond',
          bond: await cj.redeemFidelityBond(Object.assign({}, coinjoinBody(req), { id: req.params && req.params.bondId }))
        }), { admin: true })]
      ];
      for (const [method, route, handler] of coinjoinRoutes) {
        this.http._addRoute(method, route, handler);
      }
      /* Named federation mailbox (services/federations.js): members without a Fabric peer read and post signed frames */
      /* Editable documents: each version's history and provenance (public, like the catalog) */
      const documentRoute = (fn, opts = {}) => {
        const limit = Number(opts.limit) || 60;
        const hits = new Map();
        return (req, res) => {
          const run = async () => {
            const now = Date.now();
            const who = String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
            const seen = hits.get(who);
            if (!seen || now - seen.since > 60000) {
              hits.set(who, { since: now, count: 1 });
              if (hits.size > 10000) hits.delete(hits.keys().next().value);
            } else if (++seen.count > limit) {
              return res.status(429).json({ status: 'error', message: 'Too many requests; try again in a minute.' });
            }
            try {
              const out = await fn(req);
              if (out && out.status === 'error') {
                return res.status(/not found|no contract/.test(out.message || '') ? 404 : 400).json(out);
              }
              return res.json(out);
            } catch (err) {
              return res.status(400).json({ status: 'error', message: err && err.message ? err.message : String(err) });
            }
          };
          if (String(req.method || 'GET').toUpperCase() === 'GET') return this.http.jsonOrShell(req, res, run);
          return run();
        };
      };
      const documentParam = (req) => this._normalizeDocumentId(req && req.params && req.params.id);
      this.http._addRoute('GET', '/documents/:id/revisions', documentRoute(async (req) => {
        const id = documentParam(req);
        if (!id) return { status: 'error', message: 'id required' };
        return this._listDocumentRevisions(id);
      }, { limit: 120 }));
      this.http._addRoute('GET', '/documents/:id/provenance', documentRoute(async (req) => {
        const id = documentParam(req);
        if (!id) return { status: 'error', message: 'id required' };
        const provenance = this.documentContracts ? this.documentContracts.provenanceFor(id) : null;
        if (!provenance) return { status: 'error', message: 'document has no contract history (not found)' };
        return provenance;
      }, { limit: 120 }));
      this.http._addRoute('POST', '/documents/:id/revisions', documentRoute(async (req) => {
        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const auth = String(req.headers && req.headers.authorization || '');
        const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null;
        const row = this.documentContracts ? this.documentContracts.contractFor(documentParam(req)) : null;
        const parsed = parseDocumentContractFrame(body.fabric || body.frame || body.hex || '');
        if (row && parsed.ok && parsed.contractId !== row.contractId) {
          return { status: 'error', message: 'frame belongs to another document contract' };
        }
        return this._submitDocumentRevisionFrame(Object.assign({}, body, { adminToken: body.adminToken || bearer }));
      }, { limit: 30 }));

      const federationBody = (req) => ((req && req.body && typeof req.body === 'object') ? req.body : {});
      this.http._addRoute('GET', '/services/federations', this._federationRoute((f) => ({
        type: 'FederationsStatus',
        available: true,
        network: f.settings.network,
        pubkey: f.pubkey
      }), { limit: 120 }));
      this.http._addRoute('GET', '/services/federations/messages', this._federationRoute(
        (f, req) => this._readFederationMailbox(f, req),
        { limit: 120 }
      ));
      this.http._addRoute('POST', '/services/federations/messages', this._federationRoute(async (f, req) => (
        Object.assign({ type: 'FederationMessageAccepted' }, await f.submitFrame(federationBody(req).fabric))
      ), { limit: 30 }));
      this.http._addRoute('GET', '/services/federations/:federationId/vault', this._federationRoute(async (f, req) => (
        Object.assign({ type: 'FederationVault' }, await f.vault(req.params && req.params.federationId))
      ), { limit: 30 }));
      this.http._addRoute('POST', '/services/federations/:federationId/transactions', this._federationRoute(async (f, req) => (
        Object.assign({ type: 'FederationTransaction' }, await f.broadcastTransaction(req.params && req.params.federationId, federationBody(req).txHex))
      ), { limit: 10 }));
      /* Federation pages: the operator sees every federation, a Passport member those naming their cosigner key */
      const federationPage = (handler) => (req, res) => this.http.jsonOrShell(req, res, () => handler(req, res));
      this.http._addRoute('GET', '/federations', federationPage(this._federationRoute(async (f, req) => {
        const viewer = await this._federationViewer(req);
        if (viewer.role === 'anonymous') throw new Error('unknown federation');
        return { type: 'Federations', viewer, federations: f.listFor(viewer) };
      }, { limit: 120 })));
      this.http._addRoute('GET', '/federations/:federationId', federationPage(this._federationRoute(async (f, req) => {
        const viewer = await this._federationViewer(req);
        return { type: 'Federation', federation: await f.getFor(req.params && req.params.federationId, viewer) };
      }, { limit: 120 })));
      this.http._addRoute('GET', '/federations/:federationId/messages', this._federationRoute(async (f, req) => {
        const viewer = await this._federationViewer(req);
        const federation = await f.getFor(req.params && req.params.federationId, viewer);
        const q = req.query || {};
        return Object.assign({ type: 'FederationMessages', federationId: federation.id }, f.framesForFederation(federation.id, { since: q.since, limit: q.limit }));
      }, { limit: 120 }));
      /* Document Market: ranked chunk index + local provider telemetry (services/market.js) */
      this.http._addRoute('GET', '/services/market', this._handleMarketServiceRequest.bind(this));
      this.http._addRoute('GET', '/services/market/blocks', this._handleBlockRelayRequest.bind(this));
      this.http._addRoute('GET', '/services/market/providers', this._handleMarketProvidersRequest.bind(this));
      this.http._addRoute('GET', '/services/market/chunks', this._handleMarketChunksRequest.bind(this));
      this.http._addRoute('GET', '/services/market/agent', this._handleMarketAgentRequest.bind(this));
      this.http._addRoute('PUT', '/services/market/agent', this._handleMarketAgentConfigureRequest.bind(this));
      this.http._addRoute('POST', '/services/market/agent/wants', this._handleMarketAgentWantRequest.bind(this));
      this.http._addRoute('GET', '/services/market/channels', this._handleMarketChannelsRequest.bind(this));
      this.http._addRoute('POST', '/services/market/channels', this._handleMarketChannelOpenRequest.bind(this));
      this.http._addRoute('POST', '/services/watchtower/appointments', this._handleWatchtowerAppointmentRequest.bind(this));
      /* Collaboration: contacts, email invitations, multisig-oriented groups (see functions/hubCollaboration.js) */
      hubCollaboration.registerHttp(this);
      /* Distributed execution: manifest + beacon epoch status (@fabric/core + @fabric/http) */
      if (this.settings.distributed && this.settings.distributed.enable !== false && this.distributedHttp) {
        this.distributedHttp.bind(this.http);
        this.http._addRoute('GET', '/services/distributed/vault', this._handleDistributedVaultRequest.bind(this));
        this.http._addRoute('GET', '/services/distributed/vault/utxos', this._handleDistributedVaultUtxosRequest.bind(this));
      }
      this.http._addRoute('GET', '/services/distributed/federation-registry', this._handleDistributedFederationRegistryRequest.bind(this));
      /* Lightning: GET status / collections; POST create; DELETE channel by id */
      this.http._addRoute('GET', '/services/lightning', this._handleLightningStatusRequest.bind(this));
      this.http._addRoute('GET', '/services/lightning/channels', this._handleLightningCollectionRequest.bind(this));
      this.http._addRoute('DELETE', '/services/lightning/channels/:channelId', this._handleLightningChannelDeleteRequest.bind(this));
      this.http._addRoute('GET', '/services/lightning/invoices', this._handleLightningCollectionRequest.bind(this));
      this.http._addRoute('GET', '/services/lightning/payments', this._handleLightningCollectionRequest.bind(this));
      this.http._addRoute('GET', '/services/lightning/decodes', this._handleLightningCollectionRequest.bind(this));
      this.http._addRoute('POST', '/services/lightning', this._handleLightningMutationRequest.bind(this));
      this.http._addRoute('POST', '/services/lightning/channels', this._handleLightningMutationRequest.bind(this));
      this.http._addRoute('POST', '/services/lightning/invoices', this._handleLightningMutationRequest.bind(this));
      this.http._addRoute('POST', '/services/lightning/payments', this._handleLightningMutationRequest.bind(this));
      this.http._addRoute('POST', '/services/lightning/decodes', this._handleLightningMutationRequest.bind(this));

      // Settings API: GET /settings (list + setup status), POST /settings (bootstrap when not configured)
      this.http._addRoute('GET', '/settings', this._handleSettingsListRequest.bind(this));
      this.http._addRoute('POST', '/settings', this._handleSettingsBootstrapRequest.bind(this));
      this.http._addRoute('POST', '/settings/verify-setup-ui', this._handleSettingsVerifySetupUiRequest.bind(this));
      this.http._addRoute('POST', '/settings/refresh', this._handleSettingsRefreshRequest.bind(this));
      this.http._addRoute('POST', '/settings/self-destruct', this._handleSettingsSelfDestructRequest.bind(this));
      this.http._addRoute('GET', '/settings/:name', this._handleSettingsGetRequest.bind(this));
      this.http._addRoute('PUT', '/settings/:name', this._handleSettingsPutRequest.bind(this));
      this.http._addRoute('GET', '/services/binaries', this._handleManagedBinariesGetRequest.bind(this));
      this.http._addRoute('POST', '/services/binaries', this._handleManagedBinariesInstallRequest.bind(this));
      this.http._addRoute('POST', '/services/binaries/check', this._handleManagedBinariesCheckRequest.bind(this));
      this.http._addRoute('GET', '/services/tor', this._handleTorServiceRequest.bind(this));

      mountHubPassport(this);
      if (!mountHubPassportPeer(this)) console.warn('[FABRIC:HUB]', 'Passport peer sign-in is off: this Hub has no identity key yet.');
      mountFabricDelegateHub(this, {
        dir: resolveStorePath((this.settings && this.settings.fs && this.settings.fs.path) || 'stores/hub')
      });

      // Configure routes
      this._addAllRoutes();
  }

  async _startPhase_rpc () {
      // Bind event listeners
      // this.trust(this.spa, 'FABRIC:SPA');
      this.trust(this.http, 'FABRIC:HTTP');
      this.trust(this.agent, 'FABRIC:AGENT');

      if (typeof this.http._registerBitcoin === 'function') {
        this.http._registerBitcoin(this.bitcoin || null);
      }

      this.http._registerMethod('getUnusedAddress', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) throw new Error('Bitcoin service is unavailable.');
        const address = await bitcoin.getUnusedAddress();
        return { address, network: bitcoin.network };
      });

      this.http._registerMethod('GetBitcoinStatus', async (...params) => {
        const status = await this._collectBitcoinStatus({ force: true });
        return this._rpcCallerIsOperator(params) ? status : this._redactBitcoinStatusForNonAdmin(status);
      });

      this.http._registerMethod('GetAddressBalance', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) throw new Error('Bitcoin service is unavailable.');
        const body = params[0] || {};
        const address = String(body.address || '').trim();
        if (!address) throw new Error('address is required');
        const scanObj = `addr(${address})`;
        const result = await bitcoin._makeRPCRequest('scantxoutset', ['start', [scanObj]]);
        const totalBTC = result && typeof result.total_amount === 'number' ? result.total_amount : 0;
        const totalSats = Math.round(totalBTC * 100000000);
        return {
          address,
          network: bitcoin.network || 'regtest',
          balanceSats: totalSats,
          balance: totalBTC,
          keysHeldByServer: false
        };
      });

      this.http._registerMethod('VerifyBitcoinL1Payment', async (...params) => {
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) throw new Error('Bitcoin service is unavailable.');
        const body = params[0] || {};
        const txid = String(body.txid || '').trim();
        const address = String(body.address || body.to || '').trim();
        const amountSats = Number(body.amountSats || 0);
        if (!txid) throw new Error('txid is required.');
        if (!address) throw new Error('address is required.');
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          throw new Error('amountSats must be a positive integer.');
        }
        const detail = await this._l1PaymentVerificationDetail(bitcoin, txid, address, amountSats);
        return {
          verified: !!detail.verified,
          confirmations: detail.confirmations,
          inMempool: !!detail.inMempool,
          matchedSats: detail.matchedSats,
          network: bitcoin.network,
          txid,
          address,
          amountSats: Math.round(amountSats)
        };
      });

      this.http._registerMethod('ConfirmInventoryHtlcPayment', async (...params) => {
        const body = params[0] || {};
        return this._confirmInventoryHtlcPayment(body);
      });

      this.http._registerMethod('GetInventoryHtlcSellerReveal', (...params) => {
        const body = params[0] || {};
        return this._getInventoryHtlcSellerReveal(body);
      });

      this.http._registerMethod('ClaimInventoryHtlcOnChain', async (...params) => {
        const body = params[0] || {};
        return this._claimInventoryHtlcOnChain(body);
      });

      this.http._registerMethod('OpenPurchasedDocument', async (...params) => {
        const body = params[0] || {};
        return this._openPurchasedDocument(body);
      });

      this.http._registerMethod('PayInventoryHtlc', async (...params) => {
        const body = params[0] || {};
        return this._payInventoryHtlc(body);
      });

      this.http._registerMethod('RefundInventoryHtlc', async (...params) => {
        const body = params[0] || {};
        return this._refundInventoryHtlc(body);
      });

      this.http._registerMethod('ListInventoryPurchases', (...params) => {
        const body = params[0] || {};
        return this._listInventoryPurchases(body);
      });

      this.http._registerMethod('BuildDocumentOfferEscrow', (...params) => {
        const body = params[0] || {};
        return this._buildDocumentOfferEscrow(body);
      });

      this.http._registerMethod('VerifyDocumentOfferFunding', async (...params) => {
        const body = params[0] || {};
        return this._rpcVerifyDocumentOfferFunding(body);
      });

      this.http._registerMethod('PrepareDocumentOfferDelivererClaimPsbt', async (...params) => {
        const body = params[0] || {};
        return this._rpcPrepareDocumentOfferDelivererClaimPsbt(body);
      });

      this.http._registerMethod('PrepareDocumentOfferInitiatorRefundPsbt', async (...params) => {
        const body = params[0] || {};
        return this._rpcPrepareDocumentOfferInitiatorRefundPsbt(body);
      });

      this.http._registerMethod('BroadcastSignedTransaction', async (...params) => {
        const body = params[0] || {};
        return this._rpcBroadcastSignedTransaction(body);
      });

      this.http._registerMethod('GetPayjoinStatus', async (...params) => {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        return payjoin.getCapabilities({ operator: this._rpcCallerIsOperator(params) });
      });

      this.http._registerMethod('ListPayjoinOperations', async () => {
        const payjoin = this._getPayjoinService();
        const settings = payjoin ? payjoin._operationSettings() : { enable: false };
        return { type: 'PayjoinOperations', operations: payjoinInternalOperations.listOperations(settings) };
      });

      this.http._registerMethod('CancelPayjoinSession', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        try {
          return await payjoin.cancelSession(String(body.sessionId || body.id || '').trim());
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
      });

      this.http._registerMethod('CreatePayjoinSend', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        if (!payjoin.operationEnabled('walletSend')) return { status: 'error', message: 'Internal Payjoin is off on this Hub (FABRIC_PAYJOIN_INTERNAL=1).' };
        const body = params[0] || {};
        try {
          const send = await payjoin.createSend({
            bip21: body.bip21 || body.uri,
            feeRateSatVb: body.feeRateSatVb,
            maxAdditionalFeeContributionSats: body.maxAdditionalFeeContributionSats,
            dryRun: body.dryRun === true,
            operation: 'walletSend'
          });
          if (send.txid) {
            try { this._mergePersistedTxLabel(String(send.txid), 'payjoin_send', { sendId: send.id, destination: send.address }); } catch (_) {}
          }
          return send;
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
      });

      this.http._registerMethod('GetPayjoinSend', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        return payjoin.getSend(String(body.sendId || body.id || '').trim()) || { status: 'error', message: 'Payjoin send not found' };
      });

      this.http._registerMethod('ListPayjoinSends', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        return payjoin.listSends({ limit: body.limit });
      });

      this.http._registerMethod('CancelPayjoinSend', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        try {
          return await payjoin.cancelSend(String(body.sendId || body.id || '').trim());
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
      });

      this.http._registerMethod('GetBlockRelayStatus', async () => this._getBlockRelay().getStatus());

      this.http._registerMethod('GetPeeringStatus', async () => {
        const peering = this._getPeeringService();
        if (!peering) return { status: 'error', message: 'Peering service unavailable' };
        return peering.getCapabilities();
      });

      this.http._registerMethod('GetPeeringAttestation', async () => {
        const peering = this._getPeeringService();
        if (!peering) return { status: 'error', message: 'Peering service unavailable' };
        try {
          return peering.buildOracleAttestation();
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
      });

      this.http._registerMethod('GetChallengeStatus', async () => {
        const ch = this._getChallengeService();
        if (!ch) return { status: 'error', message: 'Challenge service unavailable' };
        return ch.getCapabilities();
      });

      hubCollaboration.registerRpc(this);

      this.http._registerMethod('CreatePayjoinDeposit', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const payjoin = this._getPayjoinService();
        const bitcoin = this._getBitcoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        const walletId = String(body.walletId || (bitcoin && bitcoin.walletName) || '').trim();
        const receiveTemplate = String(body.receiveTemplate || '').trim();
        const federationXOnlyHex = String(body.federationXOnlyHex || '').trim();
        let address = String(body.address || '').trim();
        if (!receiveTemplate) {
          address = address || (bitcoin ? await bitcoin.getUnusedAddress() : '');
        }
        if (!receiveTemplate && !address) return { status: 'error', message: 'address is required' };
        return payjoin.createDepositSession({
          walletId,
          amountSats: Number(body.amountSats || 0),
          label: String(body.label || body.memo || ''),
          memo: String(body.memo || ''),
          expiresInSeconds: Number(body.expiresInSeconds || 0) || undefined,
          address,
          receiveTemplate,
          federationXOnlyHex: federationXOnlyHex || undefined,
          receiverContribution: payjoinContributionFlag(body)
        });
      });

      this.http._registerMethod('ListPayjoinSessions', (...params) => {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const body = params[0] || {};
        const limit = Math.max(1, Math.min(200, Number(body.limit || 25)));
        const includeExpired = body.includeExpired !== false;
        return payjoin.listSessions({ limit, includeExpired }).map((session) => payjoin.getSession(session.id, {
          includeProposals: true,
          proposalSummariesOnly: true
        }));
      });

      this.http._registerMethod('GetPayjoinSession', (...params) => {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        const sessionId = String(body.sessionId || body.id || body || '').trim();
        if (!sessionId) return { status: 'error', message: 'sessionId is required' };
        const session = payjoin.getSession(sessionId, this._rpcCallerIsOperator(params) ? { includeProposals: true } : { view: 'payer' });
        if (!session) return { status: 'error', message: 'Payjoin session not found' };
        return session;
      });

      this.http._registerMethod('SubmitPayjoinProposal', async (...params) => {
        const payjoin = this._getPayjoinService();
        if (!payjoin) return { status: 'error', message: 'Payjoin service unavailable' };
        const body = params[0] || {};
        const sessionId = String(body.sessionId || body.id || '').trim();
        if (!sessionId) return { status: 'error', message: 'sessionId is required' };
        const result = await payjoin.submitProposal(sessionId, {
          psbt: body.psbt,
          txhex: body.txhex
        });
        try {
          const prop = result && result.proposal;
          const tid = prop && payjoin.extractProposalTxid(prop);
          if (tid) {
            this._mergePersistedTxLabel(tid, 'payjoin', { sessionId, proposalId: prop.id });
          }
        } catch (_) {}
        if (!this._rpcCallerIsOperator(params)) {
          return {
            status: result.status,
            sessionId: result.sessionId,
            proposalId: result.proposal && result.proposal.id,
            bip78Psbt: result.bip78Psbt,
            bip78Error: result.bip78Error,
            session: payjoin.getSession(result.sessionId, { view: 'payer' })
          };
        }
        return result;
      });

      // Relay a CONTRACT_PROPOSAL (batched messages + Merkle + JSON Patch + optional PSBT). Params: ({ payload, verify?, txid? })
      this.http._registerMethod('SubmitContractProposal', async (...params) => {
        const body = params[0] || {};
        let payload = body.payload;
        if (!payload && body.payloadJson) {
          try { payload = JSON.parse(String(body.payloadJson)); } catch (_) { payload = null; }
        }
        if (!payload || typeof payload !== 'object') {
          return { status: 'error', message: 'payload (object) or payloadJson (string) is required' };
        }
        const verify = body.verify !== false;
        if (verify) {
          const v = contractProposalExchange.verifyContractProposalPayload(payload);
          if (!v.ok) return { status: 'error', message: v.error || 'ContractProposal verification failed' };
        }
        const json = JSON.stringify(payload);
        try {
          const msg = Message.fromVector(['ContractProposal', json]);
          if (this._fabricKey) msg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') this.http.broadcast(msg);
          // Browsers get JSON over WebSocket; Fabric peers require the field body.
          const p2pMsg = Message.fromLegacyBody('CONTRACT_PROPOSAL', payload).signWithKey(this.agent.key);
          this.agent.relayFrom('_client', p2pMsg);
        } catch (err) {
          console.error('[HUB] SubmitContractProposal relay error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'relay failed' };
        }
        let txid = body.txid ? String(body.txid).trim() : '';
        if (!txid && payload.psbt && payload.psbt.proposalBase64) {
          try {
            txid = psbtFabric.extractTransactionId(payload.psbt.proposalBase64);
          } catch (_) {}
        }
        if (txid && /^[a-fA-F0-9]{64}$/.test(txid)) {
          try {
            this._mergePersistedTxLabel(txid, 'contract_proposal', {
              contractId: payload.contractId || undefined
            });
          } catch (_) {}
        }
        return { status: 'success', type: 'SubmitContractProposalResult', txid: txid || undefined };
      });

      this.http._registerMethod('AddPeer', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const peer = params[0];
        try {
          const normalized = this._connectPeer(peer);
          console.debug('[HUB] AddPeer:', normalized);
          return { status: 'success' };
        } catch (err) {
          console.error('[HUB] AddPeer error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'connect failed' };
        }
      });

      this.http._registerMethod('RemovePeer', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const idOrAddress = params[0] && (params[0].address || params[0].id || params[0]);
        if (!idOrAddress) return { status: 'error', message: 'id or address required' };
        const ok = this._disconnectPeer(idOrAddress);
        return ok ? { status: 'success' } : { status: 'error', message: 'peer not connected' };
      });

      // Fabric P2P: send ChainSyncRequest so a compatible peer pushes inventory + replays BitcoinBlock log.
      this.http._registerMethod('RequestFabricPeerResync', (...params) => {
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const input = req.address || req.id || params[0];
        if (!input) return { status: 'error', message: 'id or address required' };
        const address = this._resolvePeerAddress(input);
        if (!address || !this.agent.connections[address]) {
          return { status: 'error', message: 'peer not connected' };
        }
        const myId = this.agent.identity && this.agent.identity.id ? String(this.agent.identity.id) : '';
        const body = {
          v: 1,
          reason: 'hub-request-fabric-resync',
          requester: myId,
          at: new Date().toISOString()
        };
        try {
          this._sendMessageToPeer(address, Message.fromLegacyBody('ChainSyncRequest', body));
          return { status: 'success', address };
        } catch (err) {
          console.error('[HUB] RequestFabricPeerResync error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'send failed' };
        }
      });

      /**
       * Source-route a payload via nested {@code P2P_FORWARD} (TCP Peer onion).
       * Params: ({ path: string[], text? } | pathArray, textOrOpts)
       * {@code path} = x-only (64 hex) or compressed (66 hex) pubkeys; first hop must be connected.
       * Does not WebSocket-flood outer onion frames.
       */
      this.http._registerMethod('SendOnion', (...params) => {
        try {
          const { invokeSendOnion } = require('../functions/sendOnionRpc');
          return invokeSendOnion(this.agent, params);
        } catch (err) {
          console.error('[HUB] SendOnion error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'sendOnion failed' };
        }
      });

      this.http._registerMethod('SendPeerMessage', (...params) => {
        const raw = params[0];
        const idOrAddress = raw && (raw.address || raw.id || raw);
        const body = params[1] || raw;
        const text = typeof body === 'string' ? body : (body && (body.text || body.content)) || '';
        if (!idOrAddress || !text) return { status: 'error', message: 'id/address and message text required' };

        // Logical target used for ActivityStreams-style metadata (id or address as provided by caller)
        const targetValue = (typeof idOrAddress === 'object' && idOrAddress)
          ? (idOrAddress.id || idOrAddress.address || String(idOrAddress))
          : String(idOrAddress);

        // Resolved network address used for the actual wire connection
        const address = this._resolvePeerAddress(idOrAddress);
        if (!address || !this.agent.connections[address]) return { status: 'error', message: 'peer not connected' };
        try {
          const clientId = body && body.clientId ? String(body.clientId) : null;
          const actorId = (body && body.actor && body.actor.id)
            ? String(body.actor.id)
            : this.agent.identity.id;
          const chatPayload = {
            type: 'P2P_CHAT_MESSAGE',
            actor: { id: actorId },
            object: { content: text, created: Date.now() },
            // ActivityStreams-style: top-level target identifies the logical recipient (id or address),
            // independent of how we resolve the network connection.
            target: targetValue
          };
          if (clientId) chatPayload.object.clientId = clientId;

          // Mesh wire: UTF-8 text only.
          this._sendVectorToPeer(address, ['P2P_CHAT_MESSAGE', String(text)]);

          // Locally echo so this hub's UI clients also see messages it sends to peers.
          try {
            this.agent.emit('chat', { text: String(text), type: 'P2P_CHAT_MESSAGE' }, {
              signer: actorId
            });
          } catch (echoErr) {
            console.warn('[HUB] Failed to locally echo peer chat message:', echoErr);
          }

          return { status: 'success' };
        } catch (err) {
          console.error('[HUB] SendPeerMessage error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'send failed' };
        }
      });

      // Request a peer's inventory (e.g., list of documents) using FABRIC_DOCUMENT_OFFER (legacy: INVENTORY_REQUEST).
      // Params: (idOrAddress, kind = 'documents', options?)
      // options: { buyerRefundPublicKey?, htlcLocktimeBlocks?, htlcAmountSats?, inventoryTarget?, inventoryRelayTtl? }
      // — `inventoryTarget` = Fabric id of the seller when `idOrAddress` is a relay (next hop) only.
      // — `inventoryRelayTtl` caps hops (default 6, max 16); each relay decrements.
      this.http._registerMethod('RequestPeerInventory', (...params) => {
        const idOrAddress = params[0] && (params[0].address || params[0].id || params[0]);
        let kind = 'documents';
        let options = {};
        if (typeof params[1] === 'string') {
          kind = params[1] || 'documents';
          options = (params[2] && typeof params[2] === 'object') ? params[2] : {};
        } else if (params[1] && typeof params[1] === 'object') {
          options = params[1];
        }
        if (!idOrAddress) return { status: 'error', message: 'id/address required' };

        const address = this._resolvePeerAddress(idOrAddress);
        if (!address || !this.agent.connections[address]) return { status: 'error', message: 'peer not connected' };

        try {
          const hopTarget = (typeof idOrAddress === 'object' && idOrAddress)
            ? (idOrAddress.id || idOrAddress.address || String(idOrAddress))
            : String(idOrAddress);
          const inventoryTarget = options.inventoryTarget != null && String(options.inventoryTarget).trim()
            ? String(options.inventoryTarget).trim()
            : '';
          const payloadTarget = inventoryTarget || hopTarget;
          let relayTtl = 6;
          const optTtl = Number(options.inventoryRelayTtl);
          if (Number.isFinite(optTtl) && optTtl > 0) relayTtl = Math.min(16, Math.round(optTtl));

          const k = String(kind || 'documents').trim().toLowerCase();
          const payload = {
            type: k === 'documents' ? FABRIC_DOCUMENT_OFFER : 'INVENTORY_REQUEST',
            actor: { id: this.agent.identity.id },
            object: {
              kind: kind || 'documents',
              created: Date.now(),
              inventoryRelayTtl: relayTtl,
              ...(options.buyerRefundPublicKey
                ? { buyerRefundPublicKey: String(options.buyerRefundPublicKey).trim() }
                : {}),
              ...(Number(options.htlcLocktimeBlocks) > 0
                ? { htlcLocktimeBlocks: Math.min(10000, Math.round(Number(options.htlcLocktimeBlocks))) }
                : {}),
              ...(Number(options.htlcAmountSats) > 0
                ? { htlcAmountSats: Math.round(Number(options.htlcAmountSats)) }
                : {})
            },
            target: payloadTarget
          };

          this._sendGenericFabricEnvelopeToPeer(address, payload);

          return { status: 'success' };
        } catch (err) {
          console.error('[HUB] RequestPeerInventory error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'request failed' };
        }
      });

      // Send a file to a peer via P2P_FILE_SEND. Params: (idOrAddress, document)
      // document: { id, name, mime, size, contentBase64 } or { id } (hub fetches content)
      this.http._registerMethod('SendPeerFile', async (...params) => {
        const idOrAddress = params[0] && (params[0].address || params[0].id || params[0]);
        const docParam = params[1] || params[0];
        if (!idOrAddress) return { status: 'error', message: 'peer id/address required' };
        const address = this._resolvePeerAddress(idOrAddress);
        if (!address || !this.agent.connections[address]) return { status: 'error', message: 'peer not connected' };

        let doc = docParam && typeof docParam === 'object' ? docParam : null;
        const docId = doc ? doc.id : (typeof docParam === 'string' ? docParam : null);
        if (!docId) return { status: 'error', message: 'document id required' };

        try {
          if (!doc || !doc.contentBase64) {
            const storedId = this._normalizeDocumentId(docId);
            const raw = storedId ? this.fs.readFile(`documents/${storedId}.json`) : null;
            if (!raw) return { status: 'error', message: 'document not found' };
            doc = JSON.parse(raw);
            if (documentContentKey.isSealedDocument(doc) || doc.htlcFileV1) {
              const opts = params[2] || docParam || {};
              const token = opts && typeof opts === 'object' ? (opts.adminToken || opts.token) : null;
              if (!(token && this.setup && this.setup.verifyAdminToken(token))) {
                return { status: 'error', message: 'Admin token required to send a sealed or bought document.' };
              }
            }
          }
          const sendRes = await this._sendDocumentToPeerAddress(address, doc);
          if (!sendRes || sendRes.status !== 'success') {
            return { status: 'error', message: (sendRes && sendRes.message) || 'send failed' };
          }
          return { status: 'success', merkleRootHex: sendRes.merkleRootHex, blobTotal: sendRes.blobTotal };
        } catch (err) {
          console.error('[HUB] SendPeerFile error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'send failed' };
        }
      });

      // Submit a chat message for broadcast to all connected clients AND all Fabric nodes.
      // Params: (body: { text|content|body, clientId?, channel?, handle?, actor?: { id } })
      // Compatible with Hub classic and application ChatManager wire shapes.
      this.http._registerMethod('SubmitChatMessage', (...params) => {
        const body = params[0] || params;
        const text = typeof body === 'string'
          ? body
          : (body && (body.text || body.content || body.body ||
            (body.object && (body.object.content || body.object.body)))) || '';
        const actorId = (body && body.actor && body.actor.id)
          ? String(body.actor.id)
          : this.agent.identity.id;
        const chatPayload = normalizeP2pChatMessage({
          type: 'P2P_CHAT_MESSAGE',
          actor: { id: actorId },
          object: {
            content: text,
            clientId: (body && (body.clientId || (body.object && body.object.clientId))) || undefined
          }
        }, { defaultActorId: actorId, signer: actorId });
        if (!chatPayload) return { status: 'error', message: 'message text required' };
        try {
          this._cacheChatMessage(chatPayload);
          const relay = Message.fromVector(['ChatMessage', JSON.stringify(chatPayload)]);
          if (this._fabricKey) relay.signWithKey(this._fabricKey);
          // Broadcast to all WebSocket clients (HTTP edge may use JSON ChatMessage)
          if (typeof this.http.broadcast === 'function') {
            this.http.broadcast(relay);
          }
          // Mesh: first-class P2P_CHAT_MESSAGE with UTF-8 text body only
          const p2pMsg = Message.fromVector(['P2P_CHAT_MESSAGE', String(text)]).signWithKey(this.agent.key);
          this.agent.relayFrom('_client', p2pMsg);
          return { status: 'success' };
        } catch (err) {
          console.error('[HUB] SubmitChatMessage error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'submit failed' };
        }
      });

      // Purge activity row and/or unpublish a document (Fabric `Tombstone` message + STATE commit).
      // Params: { messageId?: string, documentId?: string, adminToken|token } — at least one of messageId, documentId.
      this.http._registerMethod('EmitTombstone', async (...params) => {
        const body = params[0] || params;
        const messageId = body && typeof body.messageId === 'string' ? body.messageId.trim() : '';
        const documentId = body && body.documentId
          ? this._normalizeDocumentId(String(body.documentId).trim())
          : '';
        const rpcToken = body && (body.adminToken || body.token);
        if (!messageId && !documentId) return { status: 'error', message: 'messageId or documentId required' };
        if (!this.setup.verifyAdminToken(rpcToken)) {
          return { status: 'error', message: 'Admin token required to purge activity entries or unpublish.' };
        }
        return await this.recordTombstone({ messageId, documentId });
      });

      this._refreshChainState('startup-resource-sync');

      // Create a document from a locally-processed upload (content is sent from client).
      // Params: (doc: { name, mime, size, sha256, contentBase64 } | { name, mime, filePath })
      // filePath is operator-local ingest (admin token): read bytes from disk instead of
      // shipping multi-MiB base64 over JSON-RPC (Passport / installer publish scripts).
      this.http._registerMethod('CreateDocument', async (...params) => {
        const doc = params[0];
        if (!doc || typeof doc !== 'object') return { status: 'error', message: 'document payload required' };

        const name = doc.name ? String(doc.name) : 'upload';
        const mime = doc.mime ? String(doc.mime) : 'application/octet-stream';
        let contentBase64 = doc.contentBase64 ? String(doc.contentBase64) : '';
        const filePathRaw = doc.filePath != null ? String(doc.filePath).trim() : '';

        if (!contentBase64 && filePathRaw) {
          const token = String(doc.adminToken || doc.token || params[1] && (params[1].adminToken || params[1].token) || '').trim();
          const tokenOk = token && this.setup && typeof this.setup.verifyAdminToken === 'function'
            ? this.setup.verifyAdminToken(token)
            : false;
          // HTTP JSON-RPC sets loopback via AsyncLocalStorage (not a shared Hub field).
          const rpcLocal = _rpcHttpLocalStore.getStore();
          const loopback = !!(rpcLocal && rpcLocal.isLocal === true);
          if (!tokenOk && !loopback) {
            return { status: 'error', message: 'filePath ingest requires adminToken (or loopback HTTP JSON-RPC)' };
          }
          let abs;
          try {
            abs = fs.realpathSync(path.resolve(filePathRaw));
          } catch (_) {
            return { status: 'error', message: 'filePath not found' };
          }
          let st;
          try {
            st = fs.statSync(abs);
          } catch (_) {
            return { status: 'error', message: 'filePath not found' };
          }
          if (!st.isFile()) return { status: 'error', message: 'filePath must be a file' };
          const bufferFromDisk = fs.readFileSync(abs);
          const sizeErrDisk = this._validateDocumentSize(bufferFromDisk);
          if (sizeErrDisk) return sizeErrDisk;
          contentBase64 = bufferFromDisk.toString('base64');
        }

        if (!contentBase64) return { status: 'error', message: 'contentBase64 required' };

        const buffer = Buffer.from(contentBase64, 'base64');
        const sizeErr = this._validateDocumentSize(buffer);
        if (sizeErr) return sizeErr;
        if (looksLikeBulkSecurityAdvisory(doc) || looksLikeBulkSecurityAdvisory(buffer) || looksLikeBulkSecurityAdvisory(name)) {
          return { status: 'error', message: 'bulk security-advisory documents are not ingested' };
        }
        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
        if (doc.sha256 && String(doc.sha256).trim().toLowerCase() !== sha256) {
          return { status: 'error', message: 'sha256 does not match the content' };
        }
        const id = sha256;
        const existingRaw = this.fs && typeof this.fs.readFile === 'function'
          ? this.fs.readFile(`documents/${id}.json`)
          : null;
        if (existingRaw) {
          // Same bytes by construction; rewriting would drop a seal or a price.
          const existing = parseFilesystemJson(existingRaw) || {};
          const { contentBase64: _held, ...existingMeta } = existing;
          this._state.documents = this._state.documents || {};
          if (!this._state.documents[id]) {
            this._state.documents[id] = {
              id,
              sha256: existingMeta.sha256 || id,
              name: existingMeta.name,
              mime: existingMeta.mime,
              size: existingMeta.size,
              created: existingMeta.created,
              lineage: existingMeta.lineage || id,
              parent: existingMeta.parent || null,
              revision: existingMeta.revision || 1,
              edited: existingMeta.edited || existingMeta.created
            };
          }
          return { type: 'CreateDocumentResult', document: { ...existingMeta, id }, existing: true };
        }
        if (!this._documentStoreHasRoom(buffer.length)) {
          return { status: 'error', message: 'This Hub has no room left for documents (DISK_ALLOCATION_MB).' };
        }
        const now = new Date().toISOString();

        const meta = {
          id,
          sha256,
          name,
          mime,
          size: buffer.length,
          created: now,
          lineage: id,
          parent: null,
          revision: 1,
          edited: now
        };

        try {
          // Persist the document (metadata + base64) under the hub's filesystem store
          await this.fs.publish(`documents/${id}.json`, {
            ...meta,
            contentBase64
          });
        } catch (err) {
          // Persistence failures should not prevent the RPC from succeeding
          // in test/dev scenarios, but we log them for diagnosis.
          console.error('[HUB] CreateDocument persistence error (continuing with in-memory doc):', err);
        }

        // Keep a lightweight index in memory/state (no content)
        this._state.documents = this._state.documents || {};
        this._state.documents[id] = meta;
        // Local creation is not a major global state update; message log
        // updates occur when resource collections (public state) are changed.
        this._refreshChainState('create-document');

        // Push network status so document lists update
        if (typeof pushNetworkStatus === 'function') pushNetworkStatus();

        // Record activity for local document creation.
        this.recordActivity({
          type: 'Create',
          object: {
            type: 'Document',
            id,
            name,
            mime,
            size: meta.size,
            sha256
          }
        });

        return { type: 'CreateDocumentResult', document: meta };
      });

      // List documents (metadata only)
      this.http._registerMethod('ListDocuments', async (...params) => {
        try {
          const docs = this._state.documents || {};
          const collections = (this._state.content && this._state.content.collections && this._state.content.collections.documents) || {};
          const contracts = (this._state.content && this._state.content.collections && this._state.content.collections.contracts) || {};

          // Build quick index from backing document id (sha256 key) -> storageContractId (first match)
          const contractIndex = {};
          for (const [cid, c] of Object.entries(contracts)) {
            if (!c || !c.document) continue;
            if (!contractIndex[c.document]) {
              contractIndex[c.document] = cid;
            }
          }

          const unionIds = new Set(Object.keys(docs));
          for (const id of Object.keys(collections)) {
            const row = collections[id];
            if (row && row.published) unionIds.add(id);
          }

          const list = [...unionIds].map((id) => {
            const publishedMeta = collections[id];
            const meta = docs[id] || (publishedMeta
              ? {
                id: publishedMeta.id || id,
                sha256: publishedMeta.sha256 || id,
                name: publishedMeta.name,
                mime: publishedMeta.mime || 'application/octet-stream',
                size: publishedMeta.size != null ? publishedMeta.size : 0,
                created: publishedMeta.created,
                lineage: publishedMeta.lineage || publishedMeta.id || id,
                parent: publishedMeta.parent != null ? publishedMeta.parent : null,
                revision: publishedMeta.revision != null ? publishedMeta.revision : 1,
                edited: publishedMeta.edited || publishedMeta.created
              }
              : null);
            if (!meta || !meta.id) return null;
            const backingId = meta.sha256 || meta.id;
            const storageContractId = contractIndex[backingId];
            return Object.assign(
              {},
              meta,
              publishedMeta && publishedMeta.published ? { published: publishedMeta.published, purchasePriceSats: publishedMeta.purchasePriceSats } : null,
              storageContractId ? { storageContractId } : null
            );
          }).filter(Boolean).sort((a, b) => {
            const ta = a && a.created ? new Date(a.created).getTime() : 0;
            const tb = b && b.created ? new Date(b.created).getTime() : 0;
            return tb - ta;
          });

          const bitcoin = this._getBitcoinService();
          let txChainByTxid = {};
          if (bitcoin) {
            const fundTxids = [];
            for (const row of list) {
              if (!row || !row.storageContractId) continue;
              const c = contracts[row.storageContractId];
              if (c && c.txid) fundTxids.push(String(c.txid).trim());
            }
            txChainByTxid = await this._l1TxChainStatusBatch(bitcoin, fundTxids);
          }

          const listWithStorageL1 = list.map((row) => {
            if (!row || !row.storageContractId) return row;
            const c = contracts[row.storageContractId];
            const txid = c && c.txid ? String(c.txid).trim() : '';
            const st = txid ? txChainByTxid[txid] : null;
            if (!st) return row;
            return { ...row, storageL1Status: st };
          });

          const marketPolicy = this._documentMarketPolicy();
          let documentsOut = listWithStorageL1;
          if (marketPolicy.accumulatePeerInventories) {
            documentsOut = documentInventoryMarket.mergeCatalog(
              listWithStorageL1,
              documentInventoryMarket.listOffers(this._documentOffersMap()),
              { includeRemoteOnly: true }
            );
          }
          documentsOut = documentsOut.map((row) => documentInventoryMarket.omitPrivateMarketFields(row));

          return {
            type: 'ListDocumentsResult',
            documents: documentsOut,
            documentMarket: this._documentMarketSnapshot()
          };
        } catch (err) {
          console.error('[HUB] ListDocuments error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'list failed' };
        }
      });

      this.http._registerMethod('ListDocumentOffers', (...params) => {
        const arg = params[0];
        const documentId = this._normalizeDocumentId(arg && (arg.documentId || arg.id || (typeof arg === 'string' ? arg : '')));
        const policy = this._documentMarketPolicy();
        if (!policy.accumulatePeerInventories) {
          return {
            type: 'ListDocumentOffersResult',
            offers: [],
            documentMarket: this._documentMarketSnapshot()
          };
        }
        const map = this._documentOffersMap();
        const offers = documentId
          ? documentInventoryMarket.offersForDocument(map, documentId)
          : documentInventoryMarket.sortOffersByPrice(documentInventoryMarket.listOffers(map));
        return {
          type: 'ListDocumentOffersResult',
          documentId: documentId || null,
          offers,
          documentMarket: this._documentMarketSnapshot()
        };
      });

      this.http._registerMethod('RefreshDocumentMarket', (...params) => {
        const policy = this._documentMarketPolicy();
        if (!policy.accumulatePeerInventories) {
          return {
            type: 'RefreshDocumentMarketResult',
            requested: 0,
            peers: [],
            documentMarket: this._documentMarketSnapshot(),
            message: 'Document Market accumulate is off (FABRIC_DOCUMENT_MARKET_ACCUMULATE=1 or documents.market.accumulatePeerInventories)'
          };
        }
        const out = this._refreshConnectedDocumentInventories();
        return {
          type: 'RefreshDocumentMarketResult',
          requested: out.requested,
          peers: out.peers,
          documentMarket: this._documentMarketSnapshot()
        };
      });

      // Get a document (metadata + base64 content when held locally; sealed or
      // bought copies only with { adminToken }).
      this.http._registerMethod('GetDocument', async (...params) => {
        const arg = params[0];
        const token = arg && typeof arg === 'object' ? (arg.adminToken || arg.token) : null;
        const admin = !!(token && this.setup && this.setup.verifyAdminToken(token));
        return this._getDocumentPayload(arg, { admin });
      });

      // Create a pay-to-distribute invoice: returns address + amount for L1 payment.
      // Params: ({ documentId, amountSats, durationYears?, challengeCadence?, responseDeadline? })
      this.http._registerMethod('CreateDistributeInvoice', async (...params) => {
        if (!FEATURE_FLAGS.DISTRIBUTE) {
          return { status: 'error', message: 'Distribute is disabled (FABRIC_FEATURE_DISTRIBUTE)', documentId: null };
        }
        const config = params[0] || {};
        const documentId = this._normalizeDocumentId(config.documentId || config.id);
        if (!documentId) return { status: 'error', message: 'documentId required', documentId: null };

        const bitcoin = this._getBitcoinService();
        if (!bitcoin) {
          return { status: 'error', message: 'Bitcoin service unavailable for pay-to-distribute', documentId };
        }

        const raw = this.fs.readFile(`documents/${documentId}.json`);
        if (!raw) return { status: 'error', message: 'document not found', documentId };

        const amountSats = Number(config.amountSats || 0);
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return { status: 'error', message: 'positive amountSats required', documentId };
        }

        const address = await bitcoin.getUnusedAddress();
        const now = new Date().toISOString();
        const distributeConfig = {
          amountSats,
          desiredCopies: Math.max(1, Number(config.desiredCopies || 1)),
          durationYears: Number(config.durationYears || 4),
          challengeCadence: config.challengeCadence || 'daily',
          responseDeadline: config.responseDeadline || '10s',
          actorId: config.actorId || null
        };

        this._distributeRequests[documentId] = { address, amountSats, config: distributeConfig, createdAt: now };

        // Internal Payjoin: the invoice address gets a BIP78 session (the payer must still pay amountSats itself).
        let payjoinSession = null;
        const hook = this._payjoinHook('distributeInvoice');
        if (hook.payjoin) {
          try {
            payjoinSession = await hook.service.createDepositSession({
              walletId: bitcoin.walletName,
              address,
              amountSats: Math.round(amountSats),
              label: `distribute ${documentId.slice(0, 12)}`,
              operation: 'distributeInvoice'
            });
          } catch (err) {
            console.warn('[HUB] distribute invoice Payjoin session failed:', err && err.message ? err.message : err);
          }
        }

        return {
          type: 'CreateDistributeInvoiceResult',
          documentId,
          address,
          amountSats,
          bip21Uri: payjoinSession ? payjoinSession.bip21Uri : undefined,
          payjoinSessionId: payjoinSession ? payjoinSession.id : undefined,
          config: distributeConfig,
          network: bitcoin.network || 'regtest',
          expiresAt: now
        };
      });

      // Send a distribute proposal to a peer (offer to pay them to host a file).
      // Params: (idOrAddress, { documentId, amountSats, config?, document?, documentName? })
      this.http._registerMethod('SendDistributeProposal', (...params) => {
        if (!FEATURE_FLAGS.DISTRIBUTE) {
          return { type: 'SendDistributeProposalResult', status: 'error', message: 'Distribute is disabled (FABRIC_FEATURE_DISTRIBUTE)' };
        }
        const idOrAddress = params[0] && (params[0].address || params[0].id || params[0]);
        const body = params[1] || params[0];
        const proposal = typeof body === 'object' ? body : {};
        const documentId = this._normalizeDocumentId(proposal.documentId || proposal.document?.id);
        const amountSats = Number(proposal.amountSats || 0);
        if (!idOrAddress) {
          return { type: 'SendDistributeProposalResult', status: 'error', message: 'peer id/address required' };
        }
        if (!documentId || !Number.isFinite(amountSats) || amountSats <= 0) {
          return {
            type: 'SendDistributeProposalResult',
            status: 'error',
            message: 'documentId and positive amountSats required',
            ...(documentId ? { documentId } : {})
          };
        }
        const address = this._resolvePeerAddress(idOrAddress);
        if (!address || !this.agent.connections[address]) {
          return {
            type: 'SendDistributeProposalResult',
            status: 'error',
            message: 'peer not connected',
            documentId
          };
        }
        try {
          const targetValue = (typeof idOrAddress === 'object' && idOrAddress)
            ? (idOrAddress.id || idOrAddress.address || String(idOrAddress))
            : String(idOrAddress);
          const payload = {
            type: 'DistributeProposal',
            documentId,
            amountSats,
            config: proposal.config || {},
            document: proposal.document || null,
            documentName: proposal.documentName || (proposal.document && proposal.document.name) || documentId
          };
          const text = JSON.stringify(payload);
          this._sendVectorToPeer(address, ['P2P_CHAT_MESSAGE', text]);
          return {
            type: 'SendDistributeProposalResult',
            status: 'success',
            proposalId: `proposal:${Date.now()}:${this.agent.identity.id}`,
            documentId
          };
        } catch (err) {
          console.error('[HUB] SendDistributeProposal error:', err);
          return {
            type: 'SendDistributeProposalResult',
            status: 'error',
            message: err && err.message ? err.message : 'send failed',
            documentId
          };
        }
      });

      // Accept a distribute proposal: create invoice and send acceptance to proposer.
      // Params: ({ proposalId, documentId, amountSats, config, senderAddress })
      this.http._registerMethod('AcceptDistributeProposal', async (...params) => {
        if (!FEATURE_FLAGS.DISTRIBUTE) {
          return { status: 'error', message: 'Distribute is disabled (FABRIC_FEATURE_DISTRIBUTE)' };
        }
        const proposal = params[0] || {};
        const documentId = this._normalizeDocumentId(proposal.documentId);
        const amountSats = Number(proposal.amountSats || 0);
        const senderAddress = proposal.senderAddress || proposal.sender;
        if (!documentId || !Number.isFinite(amountSats) || amountSats <= 0) {
          const echoId = documentId || (proposal && proposal.documentId ? String(proposal.documentId) : '');
          return {
            status: 'error',
            message: 'documentId and positive amountSats required',
            ...(echoId ? { documentId: echoId } : {})
          };
        }
        if (!senderAddress) {
          return { status: 'error', message: 'senderAddress required to send acceptance', documentId };
        }
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) return { status: 'error', message: 'Bitcoin service unavailable', documentId };
        const raw = this.fs.readFile(`documents/${documentId}.json`);
        if (!raw) return { status: 'error', message: 'document not found', documentId };
        try {
          const address = await bitcoin.getUnusedAddress();
          const now = new Date().toISOString();
          const distributeConfig = {
            amountSats,
            desiredCopies: Math.max(1, Number((proposal.config && proposal.config.desiredCopies) || 1)),
            durationYears: Number((proposal.config && proposal.config.durationYears) || 4),
            challengeCadence: (proposal.config && proposal.config.challengeCadence) || 'daily',
            responseDeadline: (proposal.config && proposal.config.responseDeadline) || '10s',
            actorId: (proposal.config && proposal.config.actorId) || null
          };
          this._distributeRequests[documentId] = { address, amountSats, config: distributeConfig, createdAt: now };
          const acceptancePayload = {
            type: 'DistributeProposalAccepted',
            documentId,
            address,
            amountSats,
            config: distributeConfig,
            network: bitcoin.network || 'regtest'
          };
          const text = JSON.stringify(acceptancePayload);
          const resolved = this._resolvePeerAddress(senderAddress);
          if (resolved && this.agent.connections[resolved]) {
            this._sendVectorToPeer(resolved, ['P2P_CHAT_MESSAGE', text]);
          }
          return {
            type: 'AcceptDistributeProposalResult',
            documentId,
            address,
            amountSats,
            config: distributeConfig,
            network: bitcoin.network || 'regtest',
            sentToProposer: !!(resolved && this.agent.connections[resolved])
          };
        } catch (err) {
          console.error('[HUB] AcceptDistributeProposal error:', err);
          return {
            status: 'error',
            message: err && err.message ? err.message : 'accept failed',
            documentId
          };
        }
      });

      // Publish a document ID into the global store (hub node state.collections.documents)
      // Params: (id: string | { id: string, purchasePriceSats?: number })
      // Priced publish seals content (AES-GCM content key K) for inventory HTLC key-reveal.
      this.http._registerMethod('PublishDocument', async (...params) => {
        const arg = params[0];
        const id = this._normalizeDocumentId(arg && (arg.id || arg));
        const purchasePriceSats = arg && typeof arg === 'object' && Number.isFinite(Number(arg.purchasePriceSats))
          ? Math.max(0, Number(arg.purchasePriceSats))
          : 0;
        if (!id) return { status: 'error', message: 'id required' };
        const salesRefusal = purchasePriceSats > 0 ? this._documentSalesRefusal() : null;
        if (salesRefusal) return { status: 'error', message: salesRefusal, documentId: id };
        if (purchasePriceSats > 0 && purchasePriceSats < HTLC_MINIMUM_SATS) {
          return {
            status: 'error',
            message: `purchasePriceSats must be 0 or at least ${HTLC_MINIMUM_SATS} (smaller sales cannot be claimed on chain)`,
            documentId: id
          };
        }
        try {
          // Ensure the document exists locally
          const raw = this.fs.readFile(`documents/${id}.json`);
          if (!raw) return { status: 'error', message: 'document not found', documentId: id };
          let parsed = JSON.parse(raw);

          // Anyone may list a new free document; prices, existing listings,
          // and sealed or bought copies are the operator's.
          const listed = this._state.content.collections &&
            this._state.content.collections.documents &&
            this._state.content.collections.documents[id];
          const needsOperator = purchasePriceSats > 0 || !!listed ||
            documentContentKey.isSealedDocument(parsed) || !!parsed.htlcFileV1;
          if (needsOperator) {
            const token = arg && typeof arg === 'object' ? (arg.adminToken || arg.token) : null;
            if (!(token && this.setup && this.setup.verifyAdminToken(token))) {
              return {
                status: 'error',
                message: 'Admin token required to price, re-list, or publish a sealed document.',
                documentId: id
              };
            }
          }

          if (purchasePriceSats > 0) {
            const sealed = await this._sealDocumentForPricedPublish(id, parsed);
            parsed = sealed.parsed;
          }

          // Global store lives in this Service's state (this._state.content)
          this._state.content.collections = this._state.content.collections || {};
          this._state.content.collections.documents = this._state.content.collections.documents || {};
          this._state.content.counts = this._state.content.counts || {};

          const exists = !!this._state.content.collections.documents[id];
          const now = new Date().toISOString();
          this._state.content.collections.documents[id] = {
            id,
            document: id,
            name: parsed.name,
            mime: parsed.mime,
            size: parsed.size,
            sha256: parsed.sha256 || id,
            created: parsed.created || now,
            lineage: parsed.lineage || parsed.id || id,
            parent: parsed.parent || null,
            revision: parsed.revision || 1,
            edited: parsed.edited || parsed.created || now,
            published: now,
            ...(purchasePriceSats > 0 ? { purchasePriceSats } : {}),
            ...(documentContentKey.isSealedDocument(parsed)
              ? { encryption: { scheme: parsed.encryption.scheme, contentSha256: parsed.encryption.contentSha256 } }
              : {})
          };
          if (!exists) {
            this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
          }

          // Persist global state
          await this._appendFabricMessage('PublishDocument', {
            id,
            name: parsed.name,
            mime: parsed.mime
          });
          this._refreshChainState('publish-document');
          this.commit();

          // Update UI clients
          if (typeof pushNetworkStatus === 'function') pushNetworkStatus();

          // Record a public "Publish" activity reflecting the new global state.
          this.recordActivity({
            type: 'Add',
            object: {
              type: 'Document',
              id,
              name: parsed.name,
              mime: parsed.mime,
              size: parsed.size,
              sha256: parsed.sha256 || id,
              published: now
            },
            target: {
              type: 'Collection',
              name: 'documents'
            }
          });

          return { type: 'PublishDocumentResult', document: this._state.content.collections.documents[id] };
        } catch (err) {
          console.error('[HUB] PublishDocument error:', err);
          return {
            status: 'error',
            message: err && err.message ? err.message : 'publish failed',
            documentId: id
          };
        }
      });

      // Create an HTLC purchase invoice for a published document. Returns address + amount.
      // Params: ({ documentId, amountSats? }) — amountSats defaults to document's purchasePriceSats
      this.http._registerMethod('CreatePurchaseInvoice', async (...params) => {
        const salesRefusal = this._documentSalesRefusal();
        if (salesRefusal) return { status: 'error', message: salesRefusal, documentId: null };
        const config = params[0] || {};
        const documentId = this._normalizeDocumentId(config.documentId || config.id);
        if (!documentId) return { status: 'error', message: 'documentId required', documentId: null };

        const bitcoin = this._getBitcoinService();
        if (!bitcoin) {
          return { status: 'error', message: 'Bitcoin service unavailable for document purchase', documentId };
        }

        const raw = this.fs.readFile(`documents/${documentId}.json`);
        if (!raw) return { status: 'error', message: 'document not found', documentId };

        const parsed = JSON.parse(raw);
        const collections = this._state.content && this._state.content.collections && this._state.content.collections.documents;
        const publishedMeta = collections && collections[documentId];
        if (!publishedMeta || !publishedMeta.published) {
          return { status: 'error', message: 'document is not published', documentId };
        }

        const contentBase64 = parsed.contentBase64;
        if (!contentBase64) return { status: 'error', message: 'document content not available', documentId };
        const contentBuffer = Buffer.from(contentBase64, 'base64');
        const contentSize = contentBuffer.length;
        const costPerByteSats = Math.max(0, Number(this.setup.getSetting('COST_PER_BYTE_SATS') || 0.01));
        const floorSats = costPerByteSats > 0 ? Math.ceil(contentSize * costPerByteSats) : 0;
        const docPrice = Number(publishedMeta.purchasePriceSats || 0);
        // A buyer may offer more than the listing, never less.
        const offered = Number(config.amountSats) > 0 ? Math.round(Number(config.amountSats)) : 0;
        const amountSats = Math.max(docPrice, floorSats, offered);
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return {
            status: 'error',
            message: 'document has no purchase price. Set purchasePriceSats when publishing or configure COST_PER_BYTE_SATS.',
            documentId
          };
        }

        const contentKey = documentContentKey.readContentKey(this.fs, documentId);
        let resolved;
        try {
          resolved = documentPaymentHash.resolveDocumentContentHashHex({
            documentId,
            parsed,
            contentKey: contentKey || undefined,
            sealed: !!(contentKey && documentContentKey.isSealedDocument(parsed))
          });
        } catch (e) {
          return {
            status: 'error',
            message: e && e.message ? e.message : 'document payment hash resolve failed',
            documentId
          };
        }
        const contentHash = resolved.contentHashHex;
        const sealed = resolved.binding === 'sealed';

        const refused = await this._makeRoomForPurchaseInvoice(bitcoin);
        if (refused) return { status: 'error', message: refused, documentId };

        const address = await bitcoin.getUnusedAddress();
        const now = new Date().toISOString();
        // Each invoice is its own address; only the caller holding its claim token
        // can redeem it, since the payment txid is public once broadcast.
        const invoiceId = crypto.randomBytes(16).toString('hex');
        const claimToken = crypto.randomBytes(32).toString('hex');
        this._loadPurchaseInvoices()[invoiceId] = {
          invoiceId,
          documentId,
          address,
          amountSats,
          contentHash,
          contentHashHex: contentHash,
          binding: resolved.binding,
          sealed,
          claimTokenHash: crypto.createHash('sha256').update(claimToken).digest('hex'),
          createdAt: now
        };
        this._persistPurchaseInvoices();

        return {
          type: 'CreatePurchaseInvoiceResult',
          documentId,
          invoiceId,
          claimToken,
          address,
          amountSats,
          contentHash,
          contentHashHex: contentHash,
          binding: resolved.binding,
          sealed,
          network: bitcoin.network || 'regtest',
          expiresAt: new Date(Date.parse(now) + PURCHASE_INVOICE_TTL_MS).toISOString()
        };
      });

      // Claim purchase: verify L1 payment; for sealed docs return plaintext + content key preimage.
      // Params: ({ documentId, txid })
      this.http._registerMethod('ClaimPurchase', async (...params) => {
        const salesRefusal = this._documentSalesRefusal();
        if (salesRefusal) return { status: 'error', message: salesRefusal, documentId: null };
        const config = params[0] || {};
        const documentId = this._normalizeDocumentId(config.documentId || config.id);
        const txid = config.txid ? String(config.txid).trim() : null;
        if (!documentId) return { status: 'error', message: 'documentId required', documentId: null };
        if (!txid) return { status: 'error', message: 'txid required (proof of payment)', documentId };

        const bitcoin = this._getBitcoinService();
        const pending = this._findPurchaseInvoice(documentId, config.claimToken, config.invoiceId);
        if (!bitcoin || !pending) {
          return { status: 'error', message: 'Purchase invoice required. Call CreatePurchaseInvoice first, pay, then pass txid with the claimToken it returned.', documentId };
        }

        const paid = await this._l1PaymentVerificationDetail(bitcoin, txid, pending.address, pending.amountSats);
        if (!paid.verified) {
          return { status: 'error', message: 'Payment verification failed. Ensure the transaction pays to the invoice address with at least the required amount.', documentId };
        }
        const pendingClaim = this._purchaseClaimPending(paid, documentId, txid);
        if (pendingClaim) return Object.assign({ type: 'ClaimPurchaseResult' }, pendingClaim);

        try {
          this._mergePersistedTxLabel(txid, 'document_purchase', { documentId });
        } catch (_) {}

        const raw = this.fs.readFile(`documents/${documentId}.json`);
        if (!raw) return { status: 'error', message: 'document not found', documentId };
        const parsed = JSON.parse(raw);
        const contentBase64 = parsed.contentBase64;
        if (!contentBase64) return { status: 'error', message: 'document content not available', documentId };

        const contentKey = documentContentKey.readContentKey(this.fs, documentId);
        let contentHash;
        let outContentBase64 = contentBase64;
        let preimageHex = null;
        try {
          const resolved = documentPaymentHash.resolveDocumentContentHashHex({
            documentId,
            parsed,
            contentKey: contentKey || undefined,
            sealed: !!(pending.sealed && contentKey && documentContentKey.isSealedDocument(parsed))
          });
          contentHash = resolved.contentHashHex;
        } catch (e) {
          return { status: 'error', message: 'Document payment hash resolve failed.', documentId };
        }
        if (contentHash !== pending.contentHash && contentHash !== pending.contentHashHex) {
          return { status: 'error', message: 'Content hash mismatch. Unlock failed.', documentId };
        }
        if (pending.sealed && contentKey && documentContentKey.isSealedDocument(parsed)) {
          try {
            const plain = parsed.encryption && parsed.encryption.perBlob
              ? this._openPerBlobDocument(parsed, contentKey, documentId)
              : documentContentKey.openCiphertext(
                Buffer.from(contentBase64, 'base64'),
                contentKey,
                parsed.encryption.iv
              );
            outContentBase64 = plain.toString('base64');
            preimageHex = contentKey.toString('hex');
          } catch (e) {
            return { status: 'error', message: e && e.message ? e.message : 'Failed to open sealed content', documentId };
          }
        }

        // Kept so the buyer can open it again with the same token.
        if (!pending.claimedTxid) {
          pending.claimedTxid = txid;
          pending.claimedAt = new Date().toISOString();
          this._persistPurchaseInvoices();
        }

        return {
          type: 'ClaimPurchaseResult',
          documentId,
          document: {
            id: parsed.id,
            name: parsed.name,
            mime: parsed.mime,
            size: parsed.size,
            sha256: parsed.sha256,
            contentBase64: outContentBase64,
            contentHash,
            ...(preimageHex ? { preimageHex } : {})
          }
        };
      });

      // Set purchase price for a published document. Admin or document owner.
      this.http._registerMethod('SetDocumentPrice', async (...params) => {
        const salesRefusal = Number(params[0] && (params[0].purchasePriceSats || params[0].amountSats)) > 0
          ? this._documentSalesRefusal()
          : null;
        if (salesRefusal) return { status: 'error', message: salesRefusal };
        const config = params[0] || {};
        const documentId = this._normalizeDocumentId(config.documentId || config.id);
        const purchasePriceSats = Math.max(0, Number(config.purchasePriceSats || config.amountSats || 0));
        if (!documentId) return { status: 'error', message: 'documentId required' };
        const priceToken = config.adminToken || config.token;
        if (!(priceToken && this.setup && this.setup.verifyAdminToken(priceToken))) {
          return { status: 'error', message: 'Admin token required to set a document price.' };
        }
        if (purchasePriceSats > 0 && purchasePriceSats < HTLC_MINIMUM_SATS) {
          return { status: 'error', message: `purchasePriceSats must be 0 or at least ${HTLC_MINIMUM_SATS}` };
        }

        this._ensureResourceCollections();
        const collections = this._state.content.collections.documents;
        const entry = collections && collections[documentId];
        if (!entry || !entry.published) {
          return { status: 'error', message: 'document not found or not published' };
        }

        if (purchasePriceSats > 0) {
          try {
            const raw = this.fs.readFile(`documents/${documentId}.json`);
            if (raw) {
              const sealed = await this._sealDocumentForPricedPublish(documentId, JSON.parse(raw));
              entry.size = sealed.parsed.size;
              entry.encryption = {
                scheme: sealed.parsed.encryption.scheme,
                contentSha256: sealed.parsed.encryption.contentSha256
              };
            }
          } catch (e) {
            return { status: 'error', message: e && e.message ? e.message : 'failed to seal document for priced listing' };
          }
        }

        entry.purchasePriceSats = purchasePriceSats > 0 ? purchasePriceSats : undefined;
        if (purchasePriceSats <= 0) delete entry.purchasePriceSats;
        this._refreshChainState('set-document-price');
        if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
        return { type: 'SetDocumentPriceResult', documentId, purchasePriceSats: entry.purchasePriceSats };
      });

      // Edit an existing document and create a new revision.
      // Params: ({ id, contentBase64|content, mime?, name?, publish? })
      this.http._registerMethod('EditDocument', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const sourceId = this._normalizeDocumentId(req.id || params[0]);
        if (!sourceId) return { status: 'error', message: 'id required' };

        try {
          const sourceRaw = this.fs.readFile(`documents/${sourceId}.json`);
          if (!sourceRaw) return { status: 'error', message: 'document not found' };
          const source = JSON.parse(sourceRaw);
          const isOperator = this._verifyOperatorAdminToken(req.adminToken || req.token);
          const sourceSealed = documentContentKey.isSealedDocument(source) || !!source.htlcFileV1;
          if (sourceSealed) {
            if (!isOperator) {
              return { status: 'error', message: 'Admin token required to edit a sealed or bought document.' };
            }
            if (req.contentBase64 == null && req.content == null) {
              return { status: 'error', message: 'content required to revise a sealed document' };
            }
          }
          // An editable document's versions are signed by this Hub; only its operator signs.
          const sourceContract = this.documentContracts ? this.documentContracts.contractFor(sourceId) : null;
          if (sourceContract && !isOperator) {
            return { status: 'error', message: 'Admin token required to edit an editable document (each version is signed by this Hub).' };
          }
          const catalogRows = (this._state.content.collections && this._state.content.collections.documents) || {};
          const sourceListing = catalogRows[sourceId] || null;
          // A new version keeps the price it replaces unless the operator sets one.
          let nextPriceSats = sourceListing && Number(sourceListing.purchasePriceSats) > 0
            ? Math.round(Number(sourceListing.purchasePriceSats))
            : 0;
          if (req.purchasePriceSats != null && Number.isFinite(Number(req.purchasePriceSats))) {
            if (!isOperator) return { status: 'error', message: 'Admin token required to price a document.' };
            nextPriceSats = Math.max(0, Math.round(Number(req.purchasePriceSats)));
          }
          if (nextPriceSats > 0 && nextPriceSats < HTLC_MINIMUM_SATS) {
            return { status: 'error', message: `purchasePriceSats must be 0 or at least ${HTLC_MINIMUM_SATS}` };
          }
          if (nextPriceSats > 0 && !isOperator) {
            return { status: 'error', message: 'Admin token required to edit a priced document.' };
          }
          const salesRefusal = nextPriceSats > 0 ? this._documentSalesRefusal() : null;
          if (salesRefusal) return { status: 'error', message: salesRefusal };

          const nextName = req.name ? String(req.name) : String(source.name || 'document');
          const nextMime = req.mime ? String(req.mime) : String(source.mime || 'application/octet-stream');

          let nextContentBase64 = source.contentBase64 || '';
          if (req.contentBase64 != null) {
            nextContentBase64 = String(req.contentBase64);
          } else if (req.content != null) {
            nextContentBase64 = Buffer.from(String(req.content), 'utf8').toString('base64');
          }

          if (!nextContentBase64) return { status: 'error', message: 'content required' };
          const buffer = Buffer.from(nextContentBase64, 'base64');
          const sizeErr = this._validateDocumentSize(buffer);
          if (sizeErr) return sizeErr;
          if (looksLikeBulkSecurityAdvisory(buffer) || looksLikeBulkSecurityAdvisory(nextName)) {
            return { status: 'error', message: 'bulk security-advisory documents are not ingested' };
          }

          const now = new Date().toISOString();
          const nextId = crypto.createHash('sha256').update(buffer).digest('hex');
          const clashRaw = nextId !== sourceId ? this.fs.readFile(`documents/${nextId}.json`) : null;
          const clash = clashRaw ? parseFilesystemJson(clashRaw) : null;
          if (clash && (documentContentKey.isSealedDocument(clash) || clash.htlcFileV1)) {
            return { status: 'error', message: 'that content is already held as a sealed document', documentId: nextId };
          }
          if (sourceContract) {
            const clashContract = this.documentContracts.contractFor(nextId);
            if (clashContract && clashContract.contractId !== sourceContract.contractId) {
              return { status: 'error', message: 'that content is already a version of another editable document', documentId: nextId };
            }
          }
          if (nextId === sourceId && sourceSealed) {
            return { status: 'error', message: 'content unchanged', documentId: nextId };
          }
          const lineage = source.lineage || source.id || sourceId;
          const nextRevision = sourceContract
            ? sourceContract.revision + 1
            : Number(source.revision || 1) + 1;

          let nextDocument = {
            id: nextId,
            sha256: nextId,
            name: nextName,
            mime: nextMime,
            size: buffer.length,
            created: now,
            edited: now,
            lineage,
            parent: source.id || sourceId,
            revision: nextRevision,
            ...(sourceContract ? { contractId: sourceContract.contractId } : {}),
            contentBase64: nextContentBase64
          };

          await this.fs.publish(`documents/${nextId}.json`, nextDocument);

          this._state.documents = this._state.documents || {};
          this._state.documents[nextId] = {
            id: nextId,
            sha256: nextId,
            name: nextName,
            mime: nextMime,
            size: buffer.length,
            created: now,
            edited: now,
            lineage,
            parent: source.id || sourceId,
            revision: nextRevision,
            ...(sourceContract ? { contractId: sourceContract.contractId } : {})
          };

          if (nextPriceSats > 0) {
            const sealed = await this._sealDocumentForPricedPublish(nextId, nextDocument);
            nextDocument = sealed.parsed;
          }

          let contractRevision = null;
          if (sourceContract) {
            const appended = await this.documentContracts.appendRevision({
              previousDocumentId: sourceId,
              document: {
                id: nextId,
                sha256: nextId,
                name: nextName,
                mime: nextMime,
                size: buffer.length,
                merkleRootHex: nextDocument.encryption ? nextDocument.encryption.merkleRootHex : undefined
              },
              editedAt: now,
              note: req.note
            });
            contractRevision = appended.revision;
          }

          // Earlier versions stay listed; the new one is listed alongside them.
          const shouldPublish = (req.publish !== false) || !!sourceListing;
          if (shouldPublish) {
            this._ensureResourceCollections();
            this._state.content.counts = this._state.content.counts || {};
            const exists = !!this._state.content.collections.documents[nextId];
            this._state.content.collections.documents[nextId] = {
              id: nextId,
              document: nextId,
              name: nextName,
              mime: nextMime,
              size: buffer.length,
              sha256: nextId,
              created: now,
              edited: now,
              lineage,
              parent: source.id || sourceId,
              revision: nextRevision,
              ...(sourceContract ? { contractId: sourceContract.contractId } : {}),
              published: now,
              ...(nextPriceSats > 0 ? { purchasePriceSats: nextPriceSats } : {}),
              ...(documentContentKey.isSealedDocument(nextDocument)
                ? { encryption: { scheme: nextDocument.encryption.scheme, contentSha256: nextDocument.encryption.contentSha256 } }
                : {})
            };
            if (!exists) {
              this._state.content.counts.documents = (this._state.content.counts.documents || 0) + 1;
            }
            await this._appendFabricMessage('EditDocument', {
              sourceId: source.id || sourceId,
              document: nextId,
              name: nextName,
              lineage,
              revision: nextRevision,
              ...(sourceContract ? { contract: sourceContract.contractId } : {})
            });
          }

          this._refreshChainState('edit-document');
          this.commit();
          if (typeof pushNetworkStatus === 'function') pushNetworkStatus();

          return {
            type: 'EditDocumentResult',
            published: !!shouldPublish,
            document: this._state.documents[nextId],
            ...(sourceContract
              ? { contractId: sourceContract.contractId, contractRevision, fork: !sourceContract.head }
              : {})
          };
        } catch (err) {
          console.error('[HUB] EditDocument error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'edit failed' };
        }
      });

      // List all known revisions for a document lineage.
      // Params: ({ id } | id)
      this.http._registerMethod('ListDocumentRevisions', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const resolved = this._normalizeDocumentId(req.id || params[0]);
        if (!resolved) return { status: 'error', message: 'id required' };

        return this._listDocumentRevisions(resolved);
      });

      // Make a held document editable: publish its DocumentContract (signed by
      // this Hub) and record its earlier versions as revisions. Admin only.
      // Params: ({ id, editors?, threshold?, note?, adminToken })
      this.http._registerMethod('CreateDocumentContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : { id: params[0] };
        if (!this._verifyOperatorAdminToken(req.adminToken || req.token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        try {
          const out = await this._createDocumentContract(req);
          if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
          return Object.assign({ type: 'CreateDocumentContractResult' }, out);
        } catch (err) {
          return { status: 'error', message: err && err.message ? err.message : 'could not make the document editable', contractId: err && err.contractId };
        }
      });

      // An editable document's history. Params: ({ contractId } | { id })
      this.http._registerMethod('GetDocumentContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : { id: params[0] };
        return this._getDocumentContractResult(req);
      });

      // One version's provenance: its contract's publish frame and every revision up
      // to it, as a FabricMessageCollection anyone can check. Params: ({ id })
      this.http._registerMethod('GetDocumentProvenance', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : { id: params[0] };
        const id = this._normalizeDocumentId(req.id || req.documentId);
        if (!id) return { status: 'error', message: 'id required' };
        const provenance = this.documentContracts ? this.documentContracts.provenanceFor(id) : null;
        if (!provenance) return { status: 'error', message: 'document has no contract history', documentId: id };
        return { type: 'GetDocumentProvenanceResult', documentId: id, provenance };
      });

      // A signed DocumentContract or DocumentRevision frame (`fabric:<hex>` or hex)
      // from another editor. Revisions by non-editors are refused; a publish needs
      // the admin token. Params: ({ fabric, adminToken? })
      this.http._registerMethod('SubmitDocumentRevisionFrame', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : { fabric: params[0] };
        return this._submitDocumentRevisionFrame(req);
      });

      // Create a long-term storage contract for a document, funded with Bitcoin.
      // This is a skeletal implementation that records intent; actual contract
      // negotiation, proof-of-storage challenges, and payouts live in the
      // Bitcoin/escrow services.
      //
      // Params: (config: {
      //   documentId: string,
      //   amountSats: number,
      //   txid?: string,  // required when Bitcoin available: proof of L1 payment from CreateDistributeInvoice
      //   durationYears: number,
      //   challengeCadence: 'hourly'|'daily'|'weekly'|'monthly',
      //   responseDeadline: '1s'|'5s'|'10s'|'30s'|'60s'|'10m'|'60m'
      // })
      this.http._registerMethod('CreateStorageContract', async (...params) => {
        const config = params[0] || {};
        const documentId = config.documentId || config.id;
        const txid = config.txid ? String(config.txid).trim() : null;

        const fail = (message) => ({
          type: 'CreateStorageContractFailed',
          status: 'error',
          message,
          ...(documentId ? { documentId } : {})
        });

        if (!documentId) return fail('documentId required');

        const amountSats = Number(config.amountSats || 0);
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return fail('positive amountSats required');
        }

        const bitcoin = this._getBitcoinService();
        const pending = this._distributeRequests[documentId];
        let verifiedInvoiceMeta = null;

        if (bitcoin && pending) {
          if (!txid) return fail('Payment required. Call CreateDistributeInvoice first, pay to the returned address, then pass txid to CreateStorageContract.');
          const verified = await this._verifyL1Payment(bitcoin, txid, pending.address, pending.amountSats);
          if (!verified) return fail('Payment verification failed. Ensure the transaction pays to the invoice address with at least the required amount.');
          verifiedInvoiceMeta = {
            invoiceAddress: pending.address,
            invoiceAmountSats: pending.amountSats
          };
          delete this._distributeRequests[documentId];
        } else if (bitcoin && !pending) {
          return fail('Payment required. Call CreateDistributeInvoice first with documentId and amountSats.');
        }

        const durationYears = Number(config.durationYears || 4);
        const challengeCadence = config.challengeCadence || 'daily';
        const responseDeadline = config.responseDeadline || '10s';

        let publishedStorage = null;
        if (Array.isArray(config.blobHashes) && config.blobHashes.length) {
          try {
            const Storage = require('@fabric/core/services/storage');
            publishedStorage = Storage.publish({
              blobHashes: config.blobHashes,
              documentId,
              amountSats,
              merkleRootHex: config.merkleRootHex || null,
              challengeCadence,
              responseDeadline
            });
          } catch (e) {
            return fail(e && e.message ? e.message : 'storage publish failed');
          }
        }
        const storageRootHex = publishedStorage
          ? publishedStorage.merkleRootHex
          : (config.merkleRootHex ? String(config.merkleRootHex).toLowerCase() : null);
        const desiredCopies = Math.max(1, Number(pending ? pending.config?.desiredCopies : config.desiredCopies) || 1);
        const ownerId = config.actorId || (this.agent && this.agent.identity && this.agent.identity.id) || null;

        // Phase 3: when the publisher names eligible providers the contract is a
        // core `Bond` bounty (per-epoch Taproot outputs the publisher funds; no
        // Hub-wallet custody). Regtest / signet only — Bond refuses mainnet.
        let bondRecord = null;
        const providerPubkeys = Array.isArray(config.providerPubkeys) ? config.providerPubkeys : [];
        if (providerPubkeys.length) {
          const ch = this._getChallengeService();
          if (!ch) return fail('Challenge service required for bounty bonds.');
          try {
            const epochs = Math.max(1, Math.floor(Number(config.epochs) || 1));
            let refundAfterHeight = Number(config.refundAfterHeight) || 0;
            if (!refundAfterHeight) {
              let tip = Number(bitcoin && bitcoin.height) || 0;
              if (!(tip > 0) && bitcoin && typeof bitcoin._makeRPCRequest === 'function') {
                tip = Number(await bitcoin._makeRPCRequest('getblockcount', [])) || 0;
              }
              // A refund height counted from 0 would let the publisher take the bounty back at once.
              if (!(tip > 0)) return fail('bond: the chain tip is unknown; pass refundAfterHeight or wait for Bitcoin to sync.');
              refundAfterHeight = tip + Math.max(144, epochs * 144);
            }
            bondRecord = ch.createBounty({
              contractId: `pending:${documentId}`,
              merkleRootHex: storageRootHex,
              providerPubkeys,
              amountSats,
              epochs,
              startEpoch: config.startEpoch,
              refundAfterHeight,
              network: (bitcoin && bitcoin.network) || this.settings.network || 'regtest'
            });
          } catch (e) {
            return fail(`bond: ${e && e.message ? e.message : e}`);
          }
        }

        try {
          // Lightweight in-memory record for now; can later move to a dedicated
          // contracts collection and Bitcoin-backed escrow.
          this._ensureResourceCollections();

          const descriptor = {
            type: 'StorageContract',
            document: documentId,
            amountSats,
            durationYears,
            challengeCadence,
            responseDeadline,
            desiredCopies,
            created: new Date().toISOString(),
            ...(storageRootHex ? { merkleRootHex: storageRootHex } : {}),
            ...(publishedStorage ? { tree: publishedStorage.tree, blobTotal: publishedStorage.blobTotal, blobHashes: publishedStorage.blobHashes } : {}),
            ...(bondRecord ? { bond: bondRecord, custody: 'taproot-bounty' } : {}),
            ...(txid ? { txid } : {}),
            ...(verifiedInvoiceMeta && verifiedInvoiceMeta.invoiceAddress
              ? {
                invoiceAddress: verifiedInvoiceMeta.invoiceAddress,
                invoiceAmountSats: verifiedInvoiceMeta.invoiceAmountSats
              }
              : {})
          };

          const contract = new Actor({ content: descriptor });
          const contractId = contract.id;

          this._state.content.collections.contracts[contractId] = {
            id: contractId,
            ...descriptor,
            owner: ownerId || undefined
          };
          this._state.content.contracts = this._state.content.collections.contracts;

          if (txid) {
            try {
              this._mergePersistedTxLabel(txid, 'storage_contract', { documentId, contractId });
            } catch (_) {}
          }

          // Persist a minimal record alongside documents for durability
          try {
            await this.fs.publish(`contracts/${contractId}.json`, this._state.content.collections.contracts[contractId]);
            // Persist updated global state (includes contracts index)
            await this._appendFabricMessage('CreateStorageContract', {
              id: contractId,
              document: documentId,
              amountSats,
              durationYears,
              desiredCopies,
              ...(txid ? { txid } : {})
            });
            this._refreshChainState('create-storage-contract');
            this.commit();
            if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
          } catch (e) {
            console.error('[HUB] Failed to persist storage contract:', e);
          }

          // Record activity describing the new storage contract.
          this.recordActivity({
            type: 'Create',
            actor: ownerId ? { id: ownerId } : undefined,
            object: {
              type: 'StorageContract',
              id: contractId,
              document: documentId,
              amountSats,
              durationYears,
              challengeCadence,
              responseDeadline
            }
          });

          try {
            const ch = this._getChallengeService();
            if (ch && bondRecord) {
              // Re-key the bounty seed from the pending id to the real contract id.
              const pendingBond = ch._bonds.get(`pending:${documentId}`);
              if (pendingBond) { ch._bonds.delete(`pending:${documentId}`); ch._bonds.set(contractId, pendingBond); }
            }
            if (ch) await ch.registerFromStorageContract(this._state.content.collections.contracts[contractId]);
          } catch (e) {
            console.warn('[HUB] ChallengeService register failed:', e && e.message ? e.message : e);
          }

          return {
            type: 'CreateStorageContractResult',
            id: contractId,
            contract: this._state.content.collections.contracts[contractId]
          };
        } catch (err) {
          console.error('[HUB] CreateStorageContract error:', err);
          return fail(err && err.message ? err.message : 'create storage contract failed');
        }
      });

      // Proof-of-storage challenge index (one row per StorageContract; see ChallengeService).
      this.http._registerMethod('ListStorageChallenges', async () => {
        const ch = this._getChallengeService();
        if (!ch) {
          return { type: 'ListStorageChallengesResult', challenges: [], available: false };
        }
        return { type: 'ListStorageChallengesResult', challenges: ch.list(), available: true };
      });

      this.http._registerMethod('GetStorageChallenge', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const contractId = req.contractId || params[0];
        if (!contractId) return { status: 'error', message: 'contractId required' };
        const ch = this._getChallengeService();
        if (!ch) return { status: 'error', message: 'Challenge service unavailable' };
        const row = ch.getByContractId(contractId);
        if (!row) return { type: 'GetStorageChallengeResult', challenge: null };
        return { type: 'GetStorageChallengeResult', challenge: row };
      });

      // L1 pay-to-register for execution contracts (when Bitcoin service is enabled).
      // Params: ({ program, amountSats, name? }) — same program bytes must be submitted to CreateExecutionContract with txid.
      this.http._registerMethod('CreateExecutionRegistryInvoice', async (...params) => {
        const config = params[0] || {};
        const program = config.program;
        if (!program || typeof program !== 'object') {
          return { status: 'error', message: 'program object required' };
        }
        const validation = runExecutionProgram(program);
        if (!validation.ok) {
          return { status: 'error', message: validation.error || 'program validation failed' };
        }
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) {
          return { status: 'error', message: 'Bitcoin service unavailable; cannot create execution registry invoice.' };
        }
        const amountSats = Number(config.amountSats || 0);
        if (!Number.isFinite(amountSats) || amountSats <= 0) {
          return { status: 'error', message: 'positive amountSats required' };
        }
        const safeProg = DistributedExecution.jsonSafe(program);
        let digest;
        try {
          digest = executionProgramDigest(safeProg);
        } catch (e) {
          return {
            status: 'error',
            message: e && e.message ? e.message : 'program digest failed'
          };
        }
        const name = config.name ? String(config.name).trim() : '';
        try {
          const address = await bitcoin.getUnusedAddress();
          const now = new Date().toISOString();
          this._executionRegistryRequests[digest] = {
            address,
            amountSats,
            program: safeProg,
            name: name || undefined,
            createdAt: now
          };
          const netRaw = bitcoin.network != null ? String(bitcoin.network) : 'regtest';
          return {
            type: 'CreateExecutionRegistryInvoiceResult',
            programDigest: digest,
            address,
            amountSats,
            network: netRaw.trim() || 'regtest',
            name: name || undefined,
            expiresAt: now
          };
        } catch (err) {
          console.error('[HUB] CreateExecutionRegistryInvoice error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'registry invoice failed' };
        }
      });

      // Execution contract registry: validated sandboxed program. When Bitcoin is enabled, requires
      // CreateExecutionRegistryInvoice + L1 txid; otherwise free create (dev / no bitcoind).
      // Params: ({ name?: string, program, txid?, programDigest?, actorId?: string })
      this.http._registerMethod('CreateExecutionContract', async (...params) => {
        const config = params[0] || {};
        const program = config.program;
        const name = config.name ? String(config.name).trim() : '';
        if (!program || typeof program !== 'object') {
          return { status: 'error', message: 'program object required' };
        }

        const validation = runExecutionProgram(program);
        if (!validation.ok) {
          return { status: 'error', message: validation.error || 'program validation failed' };
        }

        const bitcoin = this._getBitcoinService();
        const txid = config.txid ? String(config.txid).trim() : null;
        const clientDigest = config.programDigest ? String(config.programDigest).trim().toLowerCase() : '';

        const safeProg = DistributedExecution.jsonSafe(program);
        let computedDigest;
        try {
          computedDigest = executionProgramDigest(safeProg);
        } catch (e) {
          return {
            status: 'error',
            message: e && e.message ? e.message : 'program digest failed'
          };
        }

        let verifiedInvoiceMeta = null;

        if (bitcoin) {
          const pending = clientDigest
            ? this._executionRegistryRequests[clientDigest]
            : null;
          let paymentVerified = null;
          if (pending && txid) {
            paymentVerified = await this._verifyL1Payment(
              bitcoin,
              txid,
              pending.address,
              pending.amountSats
            );
          }
          const gate = gateExecutionRegistryCreate({
            bitcoinEnabled: true,
            clientDigest,
            computedDigest,
            pending: pending || null,
            txid,
            paymentVerified,
            program: safeProg,
            stableStringify: DistributedExecution.stableStringify
          });
          if (!gate.ok) {
            return { status: 'error', message: gate.message, code: gate.code };
          }
          verifiedInvoiceMeta = gate.verifiedInvoiceMeta || null;
          // Do not burn the L1 invoice until create/persist succeeds (see delete below).
        }

        const ownerId = config.actorId || (this.agent && this.agent.identity && this.agent.identity.id) || null;

        try {
          this._ensureResourceCollections();

          const descriptor = {
            type: 'ExecutionContract',
            version: 1,
            name: name || undefined,
            program: safeProg,
            programDigest: computedDigest,
            created: new Date().toISOString(),
            validatedSteps: validation.stepsExecuted,
            // A later vault spend of this program must carry the run commitment.
            // The flag is not a Taproot input; this registry record has no vault yet.
            spendPolicy: { requireProgramRun: true },
            ...(validation.runCommitmentHex ? { runCommitmentHex: validation.runCommitmentHex } : {}),
            ...(txid ? { txid } : {}),
            ...(verifiedInvoiceMeta && verifiedInvoiceMeta.invoiceAddress
              ? {
                invoiceAddress: verifiedInvoiceMeta.invoiceAddress,
                invoiceAmountSats: verifiedInvoiceMeta.invoiceAmountSats
              }
              : {})
          };

          const contract = new Actor({ content: descriptor });
          const contractId = contract.id;

          this._state.content.collections.contracts[contractId] = {
            id: contractId,
            ...descriptor,
            owner: ownerId || undefined
          };
          this._state.content.contracts = this._state.content.collections.contracts;

          try {
            await this.fs.publish(`contracts/${contractId}.json`, this._state.content.collections.contracts[contractId]);
            if (txid) {
              try {
                this._mergePersistedTxLabel(txid, 'execution_registry', { contractId, programDigest: computedDigest });
              } catch (_) {}
            }
            await this._appendFabricMessage('CreateExecutionContract', {
              id: contractId,
              validatedSteps: validation.stepsExecuted,
              programDigest: computedDigest,
              ...(name ? { name } : {}),
              ...(txid ? { txid } : {})
            });
            this._refreshChainState('create-execution-contract');
            this.commit();
            if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
            if (bitcoin && clientDigest) {
              delete this._executionRegistryRequests[clientDigest];
            }
          } catch (e) {
            console.error('[HUB] Failed to persist execution contract:', e);
            // Leave pending invoice so the client can retry with the same L1 payment.
            delete this._state.content.collections.contracts[contractId];
            return {
              status: 'error',
              message: e && e.message ? e.message : 'failed to persist execution contract'
            };
          }

          this.recordActivity({
            type: 'Create',
            actor: ownerId ? { id: ownerId } : undefined,
            object: {
              type: 'ExecutionContract',
              id: contractId,
              name: name || undefined,
              validatedSteps: validation.stepsExecuted
            }
          });

          return {
            type: 'CreateExecutionContractResult',
            id: contractId,
            contract: this._state.content.collections.contracts[contractId]
          };
        } catch (err) {
          console.error('[HUB] CreateExecutionContract error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'create execution contract failed' };
        }
      });

      // Local operator run (returns trace; does not mutate the contract file).
      // This is not a paid ComputeOffer: a bonded job is core `functions/computeJob`.
      // Params: ({ contractId: string } | contractId)
      this.http._registerMethod('RunExecutionContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const id = String(req.contractId || req.id || params[0] || '').trim();
        if (!id) return { status: 'error', message: 'contractId required' };

        let contract = null;
        try {
          const raw = this.fs.readFile(`contracts/${id}.json`);
          if (raw) contract = JSON.parse(raw);
        } catch (e) {
          contract = null;
        }
        if (!contract) {
          const mem = this._state.content.collections.contracts && this._state.content.collections.contracts[id];
          contract = mem || null;
        }
        if (!contract || contract.type !== 'ExecutionContract') {
          return { status: 'error', message: 'execution contract not found' };
        }

        const result = runExecutionProgram(contract.program);
        const programHash = (result.programHash
          || contract.programDigest
          || null);
        let digests = {
          programHash,
          runCommitmentHex: null,
          executionRunCommitmentHex: null,
          fabricProgramRunCommitmentHex: null,
          fabricProgramRun: null
        };
        try {
          digests = buildExecutionRunOutput({
            contractId: id,
            programHash,
            result,
            program: result.program || null
          });
        } catch (e) {
          try {
            digests.executionRunCommitmentHex = computeExecutionRunCommitmentHex(id, result);
            digests.runCommitmentHex = result.runCommitmentHex
              || digests.executionRunCommitmentHex;
          } catch (_) {
            digests.runCommitmentHex = result.runCommitmentHex || null;
          }
        }
        const out = {
          type: 'RunExecutionContractResult',
          contractId: id,
          programHash: digests.programHash,
          runCommitmentHex: digests.runCommitmentHex,
          executionRunCommitmentHex: digests.executionRunCommitmentHex,
          fabricProgramRunCommitmentHex: digests.fabricProgramRunCommitmentHex,
          fabricProgramRun: digests.fabricProgramRun,
          runner: 'Machine/fabric-execution',
          ok: result.ok,
          stepsExecuted: result.stepsExecuted,
          stack: result.stack,
          trace: result.trace,
          tip: result.tip,
          error: result.error
        };
        const top = result.ok && result.stack && result.stack.length
          ? result.stack[result.stack.length - 1]
          : null;
        if (top && top.kind === 'DelegationSignRequest') {
          const validation = validateEnvelopeV1(top.envelope);
          if (validation.ok) {
            try {
              const msg = buildGenericMessageFromEnvelope(top.envelope);
              out.fabricMessageWireHex = msg.toBuffer().toString('hex');
              out.messagePrompt = {
                envelope: top.envelope,
                display: top.envelope.display || null
              };
            } catch (err) {
              out.messagePromptError = err && err.message ? err.message : String(err);
            }
          } else {
            out.messagePromptError = validation.error || 'invalid envelope';
          }
        }
        return out;
      });

      // Regtest only: OP_RETURN anchor for {@link computeExecutionRunCommitmentHex} (admin + funded wallet).
      // Params: { commitmentHex, adminToken, programHash?, contractId?, federationWitness? }
      this.http._registerMethod('AnchorExecutionRunCommitment', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const token = String(req.adminToken || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        const commitmentHex = String(req.commitmentHex || '').trim().toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(commitmentHex)) {
          return { status: 'error', message: 'commitmentHex must be 64 hex characters' };
        }
        const validators = this._distributedFederationValidatorsFromEnv();
        const threshold = this._distributedFederationThresholdEffective();
        if (validators.length > 0) {
          const executionRunAttestation = require('@fabric/core/types/program');
          const programHash = req.programHash != null ? String(req.programHash) : '';
          if (!programHash) {
            return { status: 'error', message: 'programHash required when federation validators configured' };
          }
          const witness = req.federationWitness || null;
          if (!witness) {
            return {
              status: 'error',
              message: 'federationWitness required for execution run anchor (validators configured)'
            };
          }
          const ok = executionRunAttestation.verifyExecutionRunFederationWitness(
            {
              programHash,
              runCommitmentHex: commitmentHex,
              contractId: req.contractId != null ? String(req.contractId) : null
            },
            witness,
            validators,
            threshold
          );
          if (!ok) {
            return { status: 'error', message: 'federationWitness invalid or insufficient for execution run' };
          }
        }
        const bitcoin = this._getBitcoinService();
        if (!bitcoin) {
          return { status: 'error', message: 'Bitcoin service unavailable' };
        }
        try {
          const { txid, hex } = await anchorExecutionCommitmentRegtest(bitcoin, commitmentHex);
          await this._collectBitcoinStatus({ force: true }).catch(() => {});
          return {
            type: 'AnchorExecutionRunCommitmentResult',
            commitmentHex,
            txid,
            txHex: hex
          };
        } catch (err) {
          return {
            status: 'error',
            message: err && err.message ? err.message : String(err)
          };
        }
      });

      // Regtest only: OP_RETURN Fabric hallmark (tip + contract + latest state digests). On-chain only.
      // Params: { adminToken, tipBlockHash? }
      this.http._registerMethod('PublishFabricHallmark', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._publishFabricHallmarkRpc(req);
      });

      // Sidechain / statechain global state (JSON Patch on `content`); epochs embed `payload.sidechain`.
      this.http._registerMethod('GetSidechainState', async () => {
        return this._getSidechainStateJson();
      });

      // Params: { limit?, includePatches? }
      this.http._registerMethod('GetSidechainJournal', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._getSidechainJournalJson(req);
      });

      // Params: { limit?, includeContent? }
      this.http._registerMethod('GetSidechainSnapshots', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._getSidechainSnapshotsJson(req);
      });

      // Params: { patches, basisClock, federationWitness? } or adminToken when no federation validators.
      this.http._registerMethod('SubmitSidechainStatePatch', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._submitSidechainStatePatch(req);
      });

      // Tracked application contracts (CONTRACT_PUBLISH → operator Accept → Beacon `payload.contracts`).
      this.http._registerMethod('ListTrackedApplicationContracts', (...params) => {
        void params;
        return this._getTrackedContractsSummary();
      });

      // Params: { contractId, adminToken|token }
      this.http._registerMethod('AcceptTrackedApplicationContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._acceptTrackedApplicationContract(req);
      });

      // Params: { contractId, adminToken|token }
      this.http._registerMethod('RejectTrackedApplicationContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._rejectTrackedApplicationContract(req);
      });

      // L1:L1 coinjoin market (services/coinjoin.js). Offers are public; the rest spends or
      // reveals the Hub wallet and needs { adminToken }.
      this.http._registerMethod('ListCoinjoinOffers', (...params) => this._coinjoinCall(params[0], (cj, req) => ({
        type: 'CoinjoinOffers',
        ...cj.listOffers(req)
      })));
      // Params: { adminToken, enable?, poolSizesBtc?, feeSats?, feePpm?, txFeeContributionSats?, offerTtlMs? }
      this.http._registerMethod('CreateCoinjoinOffer', (...params) => this._coinjoinCall(params[0], async (cj, req) => ({
        type: 'CoinjoinMaker',
        maker: await cj.createOffer(req)
      }), { admin: true }));
      // Params: { adminToken, amountSats, makers?, feeRateSatVb?, maxFeeSats?, requireBond? }
      this.http._registerMethod('StartCoinjoin', (...params) => this._coinjoinCall(params[0], async (cj, req) => ({
        type: 'CoinjoinRound',
        round: await cj.startCoinjoin(req)
      }), { admin: true }));
      // Params: { adminToken, roundId? } — without roundId, every round
      this.http._registerMethod('GetCoinjoinRound', (...params) => this._coinjoinCall(params[0], (cj, req) => {
        if (!req.roundId) return { type: 'CoinjoinRounds', rounds: cj.listRounds() };
        const round = cj.roundView(req.roundId);
        if (!round) throw new Error(`no coinjoin round ${req.roundId}`);
        return { type: 'CoinjoinRound', round };
      }, { admin: true }));
      // Params: { adminToken, amountSats, locktime, certBlocks? }
      this.http._registerMethod('CreateFidelityBond', (...params) => this._coinjoinCall(params[0], async (cj, req) => ({
        type: 'FidelityBond',
        bond: await cj.createFidelityBond(req)
      }), { admin: true }));
      this.http._registerMethod('ListFidelityBonds', (...params) => this._coinjoinCall(params[0], async (cj) => ({
        type: 'FidelityBonds',
        ...(await cj.listFidelityBonds())
      }), { admin: true }));
      // Params: { adminToken, id, certBlocks? }
      this.http._registerMethod('RenewBondCertificate', (...params) => this._coinjoinCall(params[0], async (cj, req) => ({
        type: 'FidelityBond',
        bond: await cj.renewBondCertificate(req)
      }), { admin: true }));
      // Params: { adminToken, id, destinationAddress?, feeSats? }
      this.http._registerMethod('RedeemFidelityBond', (...params) => this._coinjoinCall(params[0], async (cj, req) => ({
        type: 'FidelityBond',
        bond: await cj.redeemFidelityBond(req)
      }), { admin: true }));

      // ADR-001: contract Statechain for an accepted CONTRACT_PUBLISH id.
      this.http._registerMethod('GetContractSidechainState', (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._getContractSidechainStateJson(req);
      });

      // Params: { contractId, patches, basisClock?, federationWitness?, adminToken? }
      this.http._registerMethod('SubmitContractSidechainStatePatch', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._submitContractSidechainStatePatch(req);
      });

      // Beacon Federation signature collection (threshold Schnorr over epoch commitment).
      this.http._registerMethod('ListPendingBeaconEpochSignatures', (...params) => {
        void params;
        if (!this.beacon || typeof this.beacon.listPendingFederationEpochRounds !== 'function') {
          return { type: 'PendingBeaconEpochSignatures', rounds: [] };
        }
        return {
          type: 'PendingBeaconEpochSignatures',
          rounds: this.beacon.listPendingFederationEpochRounds()
        };
      });

      // Params: { commitmentDigest, pubkey, signature } — BIP340 over signingStringForBeaconEpoch
      this.http._registerMethod('SubmitBeaconEpochSignature', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        if (!this.beacon || typeof this.beacon.submitFederationEpochSignature !== 'function') {
          return { status: 'error', message: 'Beacon not available' };
        }
        return this.beacon.submitFederationEpochSignature(
          req.commitmentDigest,
          req.pubkey,
          req.signature || req.signatureHex
        );
      });

      this.http._registerMethod('GetDistributedFederationPolicy', (...params) => {
        void params;
        const fp = this._getEffectiveFederationPolicyForDistributedHttp();
        const reg = federationRegistry.loadRegistry(this.fs);
        return {
          type: 'DistributedFederationPolicy',
          source: this._distributedFederationPolicySource(),
          validators: fp.validators,
          threshold: fp.threshold,
          signatureScheme: fp.signatureScheme,
          filesystem: {
            registryDocument: federationRegistry.REGISTRY_PATH,
            policySnapshotDocument: federationRegistry.POLICY_SNAPSHOT_PATH,
            registryEntryCount: Array.isArray(reg.entries) ? reg.entries.length : 0,
            lastScannedHeight: reg.lastScannedHeight != null ? reg.lastScannedHeight : null
          }
        };
      });

      this.http._registerMethod('GetFederationRegistry', (...params) => {
        void params;
        const reg = federationRegistry.loadRegistry(this.fs);
        return {
          type: 'FederationRegistry',
          path: federationRegistry.REGISTRY_PATH,
          ...reg
        };
      });

      // Named federations (services/federations.js). Everything but GetHubIdentity needs the admin token.
      this.http._registerMethod('GetHubIdentity', async () => ({
        type: 'HubIdentity',
        status: 'success',
        pubkey: this.federations ? this.federations.pubkey : null,
        network: (this.settings.bitcoin && this.settings.bitcoin.network) || null
      }));
      this.http._registerMethod('ResolveHubIdentity', async (...params) => this._federationCall(params[0], async (_f, req) => {
        return Object.assign({ type: 'HubIdentity' }, await this._resolveHubIdentity(req.url));
      }));
      this.http._registerMethod('ListNamedFederations', async (...params) => this._federationCall(params[0], async (f) => ({
        type: 'NamedFederations',
        self: f.pubkey,
        network: f.settings.network,
        federations: f.list(),
        pending: f.pending()
      })));
      this.http._registerMethod('GetNamedFederation', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.get(req.federationId)
      })));
      this.http._registerMethod('CreateNamedFederation', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.create({ name: req.name, members: req.members, threshold: req.threshold, csvBlocks: req.csvBlocks })
      })));
      this.http._registerMethod('AddFederationSigner', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.changeMembership(req.federationId, { add: req.pubkey })
      })));
      this.http._registerMethod('RemoveFederationSigner', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.changeMembership(req.federationId, { remove: req.pubkey })
      })));
      this.http._registerMethod('AcceptFederationInvite', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.respond(req.federationId, true)
      })));
      this.http._registerMethod('DeclineFederationInvite', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'NamedFederation',
        federation: await f.respond(req.federationId, false)
      })));
      this.http._registerMethod('ResendFederationInvite', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'FederationResend',
        sent: f.resend(req.federationId)
      })));
      this.http._registerMethod('DepositToFederation', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'FederationDeposit',
        deposit: await f.deposit(req.federationId, { amountSats: req.amountSats, feeRateSatVb: req.feeRateSatVb })
      })));
      this.http._registerMethod('CreateFederationWithdrawal', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'FederationWithdrawal',
        withdrawal: await f.createWithdrawal(req.federationId, {
          destinationAddress: req.destinationAddress,
          amountSats: req.amountSats,
          feeSats: req.feeSats,
          feeRateSatVb: req.feeRateSatVb,
          utxo: req.utxo
        })
      })));
      this.http._registerMethod('ApproveFederationWithdrawal', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'FederationWithdrawal',
        withdrawal: await f.approveWithdrawal(req.federationId, req.requestId)
      })));
      this.http._registerMethod('BroadcastFederationWithdrawal', async (...params) => this._federationCall(params[0], async (f, req) => ({
        type: 'FederationWithdrawal',
        withdrawal: await f.broadcastWithdrawal(req.federationId, req.requestId)
      })));
      this.http._registerMethod('GetHubWallet', async (...params) => this._federationCall(params[0], async () => ({
        type: 'HubWallet',
        wallet: await this._hubWalletSummary()
      })));

      // Params: { adminToken, profile } — network-profile.json from `npm run deploy`
      this.http._registerMethod('ImportNetworkProfile', async (...params) => {
        const body = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._rpcImportNetworkProfile(body);
      });

      // Params: { adminToken }
      this.http._registerMethod('GetNetworkJoin', async (...params) => {
        const body = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        if (!this._verifyOperatorAdminToken(body.adminToken || body.token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        const join = this._networkJoinSettings();
        let bitcoinPeers = null;
        try {
          const bitcoin = this._getBitcoinService();
          const info = bitcoin ? await bitcoin._makeRPCRequest('getaddednodeinfo', []) : null;
          bitcoinPeers = Array.isArray(info)
            ? info.map((n) => ({ node: n.addednode, connected: !!n.connected }))
            : null;
        } catch (_) {}
        return {
          type: 'NetworkJoin',
          status: 'success',
          network: (this.settings.bitcoin && this.settings.bitcoin.network) || null,
          addnodes: join.addnodes,
          peers: join.peers,
          bitcoinPeers
        };
      });

      // Params: { fundedTxHex, destinationAddress|toAddress, feeSats?, vaultAddress?, adminToken|token }
      this.http._registerMethod('PrepareFederationVaultWithdrawalPsbt', async (...params) => {
        const body = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._rpcPrepareFederationVaultWithdrawalPsbt(body);
      });

      this.http._registerMethod('CreateFederationPegInCredit', async (...params) => {
        const body = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._rpcCreateFederationPegInCredit(body);
      });

      this.http._registerMethod('ProposeFederationPegOut', async (...params) => {
        const body = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        return this._rpcProposeFederationPegOut(body);
      });

      // Params: { validators: string[], threshold?: number, signatureScheme?: 'schnorr'|'bls', adminToken|token } — blocked when env validators override.
      this.http._registerMethod('SetDistributedFederationPolicy', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
        if (env && String(env).trim()) {
          return {
            status: 'error',
            message: 'Clear FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS on the Hub process to manage federation from the UI.'
          };
        }
        let validators = req.validators;
        if (!Array.isArray(validators)) {
          return { status: 'error', message: 'validators array required' };
        }
        validators = validators.map((v) => String(v || '').trim()).filter(Boolean);
        let threshold = req.threshold != null ? Number(req.threshold) : 1;
        if (!Number.isFinite(threshold) || threshold < 1) threshold = 1;
        if (validators.length && threshold > validators.length) threshold = validators.length;
        const signatureScheme = req.signatureScheme != null
          ? normalizeFederationSignatureScheme(req.signatureScheme)
          : this._distributedFederationSignatureSchemeEffective();
        if (!this.settings.distributed) this.settings.distributed = {};
        if (!this.settings.distributed.federation) this.settings.distributed.federation = {};
        this.settings.distributed.federation.validators = validators.slice();
        this.settings.distributed.federation.threshold = threshold;
        this.settings.distributed.federation.signatureScheme = signatureScheme;
        try {
          await this.setup.setSetting('DISTRIBUTED_FEDERATION', {
            validators: validators.slice(),
            threshold,
            signatureScheme
          });
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
        try {
          await federationRegistry.persistPolicySnapshot(this.fs, {
            validators: validators.slice(),
            threshold,
            signatureScheme,
            source: 'persisted'
          });
        } catch (e) {
          console.warn('[HUB:FEDERATION] policy snapshot publish failed:', e && e.message ? e.message : e);
        }
        this._reapplyBeaconFederationPolicy();
        try {
          await this._appendFabricMessage('DistributedFederationPolicy', {
            validators: validators.slice(),
            threshold,
            signatureScheme
          });
        } catch (e) {
          console.warn('[HUB:FEDERATION] log append failed:', e && e.message ? e.message : e);
        }
        return {
          type: 'SetDistributedFederationPolicyResult',
          status: 'success',
          validators: validators.slice(),
          threshold,
          signatureScheme
        };
      });

      // Params: { pubkey|responderPubkey, adminToken|token }
      this.http._registerMethod('AddDistributedFederationMember', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        const env = process.env.FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS;
        if (env && String(env).trim()) {
          return {
            status: 'error',
            message: 'Clear FABRIC_DISTRIBUTED_FEDERATION_VALIDATORS on the Hub process to add members from the UI.'
          };
        }
        const pk = String(req.pubkey || req.responderPubkey || '').trim();
        if (!pk) return { status: 'error', message: 'pubkey required' };
        const cur = this._distributedFederationValidatorsFromEnv().slice();
        if (cur.includes(pk)) {
          return {
            type: 'AddDistributedFederationMemberResult',
            status: 'success',
            validators: cur,
            threshold: this._distributedFederationThresholdEffective(),
            alreadyMember: true
          };
        }
        cur.push(pk);
        let threshold = this._distributedFederationThresholdEffective();
        if (!Number.isFinite(threshold) || threshold < 1) threshold = 1;
        if (cur.length && threshold > cur.length) threshold = cur.length;
        const signatureScheme = this._distributedFederationSignatureSchemeEffective();
        if (!this.settings.distributed) this.settings.distributed = {};
        if (!this.settings.distributed.federation) this.settings.distributed.federation = {};
        this.settings.distributed.federation.validators = cur;
        this.settings.distributed.federation.threshold = threshold;
        this.settings.distributed.federation.signatureScheme = signatureScheme;
        try {
          await this.setup.setSetting('DISTRIBUTED_FEDERATION', { validators: cur, threshold, signatureScheme });
        } catch (e) {
          return { status: 'error', message: e && e.message ? e.message : String(e) };
        }
        try {
          await federationRegistry.persistPolicySnapshot(this.fs, {
            validators: cur,
            threshold,
            signatureScheme,
            source: 'persisted'
          });
        } catch (e) {
          console.warn('[HUB:FEDERATION] policy snapshot publish failed:', e && e.message ? e.message : e);
        }
        this._reapplyBeaconFederationPolicy();
        try {
          await this._appendFabricMessage('DistributedFederationMemberAdded', { pubkey: pk });
        } catch (e) {
          console.warn('[HUB:FEDERATION] log append failed:', e && e.message ? e.message : e);
        }
        return {
          type: 'AddDistributedFederationMemberResult',
          status: 'success',
          validators: cur,
          threshold
        };
      });

      // Params: { peerId|address|id, contractId?, note?, proposedPolicy?, spendingTerms?,
      //           termsSummary?, groupName?, adminToken|token }
      this.http._registerMethod('InvitePeerToFederationContract', async (...params) => {
        const req = (params[0] && typeof params[0] === 'object') ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { status: 'error', message: 'adminToken required' };
        }
        const idOrAddress = req.peerId || req.address || req.id;
        if (!idOrAddress) return { status: 'error', message: 'peer id or address required' };
        const contractId = req.contractId != null ? String(req.contractId).trim() : '';
        const note = req.note != null ? String(req.note).trim().slice(0, 2000) : '';
        const address = this._resolvePeerAddress(idOrAddress);
        if (!address || !this.agent.connections[address]) {
          return { status: 'error', message: 'peer not connected' };
        }
        const targetValue = String(idOrAddress);
        const inviteId = crypto.randomBytes(16).toString('hex');
        if (!this.agent || !this.agent.identity || !this.agent.identity.id) {
          return { status: 'error', message: 'hub identity unavailable' };
        }
        const inviterHubId = String(this.agent.identity.id);
        const proposedPolicy = req.proposedPolicy != null
          ? federationContractInvite.normalizeProposedPolicy(req.proposedPolicy)
          : null;
        if (req.proposedPolicy != null && !proposedPolicy) {
          return { status: 'error', message: 'invalid proposedPolicy' };
        }
        const spendingTerms = req.spendingTerms != null
          ? federationContractInvite.normalizeSpendingTerms(req.spendingTerms)
          : null;
        if (req.spendingTerms != null && !spendingTerms) {
          return { status: 'error', message: 'invalid spendingTerms' };
        }
        const termsSummary = req.termsSummary != null && String(req.termsSummary).trim()
          ? String(req.termsSummary).trim().slice(0, 2000)
          : null;
        const groupName = req.groupName != null && String(req.groupName).trim()
          ? String(req.groupName).trim().slice(0, 80)
          : null;
        const content = federationContractInvite.buildFederationContractInviteJson({
          inviteId,
          inviterHubId,
          contractId: contractId || null,
          note: note || null,
          invitedAt: Date.now(),
          proposedPolicy: proposedPolicy || undefined,
          spendingTerms: spendingTerms || undefined,
          termsSummary: termsSummary || undefined,
          groupName: groupName || undefined
        });
        try {
          // Only the target peer gets the invite (no local chat echo to every browser).
          this._sendVectorToPeer(address, ['P2P_CHAT_MESSAGE', String(content)]);
          try {
            await this._appendFabricMessage('FederationContractInvite', {
              inviteId,
              targetPeer: targetValue,
              contractId: contractId || null,
              note: note || null,
              groupName: groupName || null,
              threshold: proposedPolicy ? proposedPolicy.threshold : null
            });
          } catch (logErr) {
            console.warn('[HUB:FEDERATION] log append failed:', logErr && logErr.message ? logErr.message : logErr);
          }
          return {
            type: 'InvitePeerToFederationContractResult',
            status: 'success',
            inviteId
          };
        } catch (err) {
          return { status: 'error', message: err && err.message ? err.message : String(err) };
        }
      });

      const buildNetworkStatus = () => {
        const chain = this._refreshChainState('network-status');
        const fabricMessages = this._getFabricMessages();
        const setupStatus = this.setup.getSetupStatus();
        const btcSvc = this._state.content && this._state.content.services && this._state.content.services.bitcoin;
        const bitcoinSnapshot = (btcSvc && btcSvc.status && typeof btcSvc.status === 'object')
          ? { ...btcSvc.status }
          : this._sanitizeBitcoinStatusForPublic(this._bitcoinStatusCache && this._bitcoinStatusCache.value);
        const emailSvc = this._state.content && this._state.content.services && this._state.content.services.email;
        const emailSnapshot = emailSvc && typeof emailSvc === 'object'
          ? {
            enabled: !!emailSvc.enabled,
            configured: !!emailSvc.configured,
            transport: emailSvc.transport || null
          }
          : { enabled: false, configured: false, transport: null };
        return {
          clock: this.http.clock,
          contract: this.contract.id,
          /** Stable Fabric P2P identity (secp256k1 pubkey hex) for sharing — does not change with contract state. */
          fabricPeerId: this.agent && this.agent.id ? String(this.agent.id) : null,
          /** Bech32 `id1…` that peers put in `target` (e.g. `RequestPeerInventory` `inventoryTarget`). */
          fabricIdentityId: this.agent && this.agent.identity && this.agent.identity.id ? String(this.agent.identity.id) : null,
          documents: this._state.documents,
          setup: setupStatus,
          publishedDocuments: (this._state.content && this._state.content.collections && this._state.content.collections.documents) ? this._state.content.collections.documents : {},
          messages: this._state.messages || {},
          fabricMessages,
          chain,
          /** Wallet-safe Bitcoin head (height, tip hash, network, mempool counts) for operator UIs (e.g. Peers). */
          bitcoin: bitcoinSnapshot,
          /** Outbound email (invitations / alerts); no secrets in this snapshot. */
          email: emailSnapshot,
          network: (() => {
            const { listenAddress, listening } = PeeringService.p2pListener(this);
            return { address: listenAddress, listening };
          })(),
          // TCP known peers plus browser WebRTC registrations (Fabric ids via metadata.fabricPeerId).
          peers: mergeFabricPeersWithWebRtcRegistry(this.agent.knownPeers, this.http.webrtcPeerList || []),
          /** Fabric P2P byte counters vs Bitcoin L1 (1 MiB / 10 min) split across 32 peers. */
          bandwidth: (() => {
            try {
              return (this.agent && this.agent.bandwidthSummary) ? this.agent.bandwidthSummary : undefined;
            } catch (_) {
              return undefined;
            }
          })(),
          // Browser WebRTC mesh peers (registered via RegisterWebRTCPeer / Bridge)
          webrtcPeers: this.http.webrtcPeerList || [],
          /** Server process FEATURE_FLAGS (see constants.js / FABRIC_FEATURE_*). */
          featureFlags: publicFeatureFlags(),
          /** Optional Document Market (peer inventory book + markup republish). Off by default. */
          documentMarket: this._documentMarketSnapshot(),
          // settings: this.settings,
          state: this.http.state,
          pubkey: this._fabricKey ? String(this._fabricKey.pubkey) : null
        };
      };

      this.http._registerMethod('GetNetworkStatus', async (...params) => {
        await this._collectBitcoinStatus({ force: false }).catch(() => {});
        const status = buildNetworkStatus();
        return fitHubNetworkStatus(this._rpcCallerIsOperator(params) ? status : redactNetworkStatusForPublic(status), NETWORK_STATUS_MAX_BYTES);
      });

      this.http._registerMethod('GetSetupStatus', (...params) => {
        return this.setup.getSetupStatus();
      });

      this.http._registerMethod('GetMerkleState', (...params) => {
        const current = this._refreshChainState('rpc-get-chain-state');
        return {
          type: 'GetMerkleStateResult',
          current,
          history: (this._state.content && this._state.content.collections && this._state.content.collections.chain)
            ? this._state.content.collections.chain
            : {}
        };
      });

      this.http._registerMethod('ListFabricMessages', (...params) => {
        return {
          type: 'ListFabricMessagesResult',
          messages: this._getFabricMessages()
        };
      });

      this.http._registerMethod('ListContractMessageQueue', (...params) => {
        const p = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const store = this._ensureContractMessageQueueStore();
        if (!store) {
          return { type: 'ListContractMessageQueueResult', status: 'error', message: 'queue unavailable' };
        }
        const contractId = p.contractId != null ? String(p.contractId).trim() : '';
        if (contractId) {
          const peerInput = p.peerKey != null ? String(p.peerKey).trim() : '';
          const rows = contractMessageQueue.listQueuedMessages(store, contractId, {
            limit: p.limit,
            includeDelivered: p.includeDelivered === true,
            peerKey: peerInput
              ? contractMessageQueue.mailboxKey(this._fabricIdForConnection(peerInput) || peerInput)
              : null,
            recipient: p.recipient || null,
            ref: p.ref || null,
            slot: p.slot || null
          });
          return {
            type: 'ListContractMessageQueueResult',
            status: 'ok',
            contractId,
            count: rows.length,
            // Opaque metadata only — hex available when includeHex is set.
            messages: rows.map((e) => ({
              hash: e.hash,
              type: e.type,
              author: e.author,
              origin: e.origin,
              enqueuedAt: e.enqueuedAt,
              deliveredTo: e.deliveredTo || {},
              hex: p.includeHex === true ? e.hex : undefined
            }))
          };
        }
        const contracts = typeof store.listContractIds === 'function' ? store.listContractIds() : [];
        return {
          type: 'ListContractMessageQueueResult',
          status: 'ok',
          contracts: contracts.map((id) => ({
            contractId: id,
            count: contractMessageQueue.listQueuedMessages(store, id, { includeDelivered: true }).length
          }))
        };
      });

      this.http._registerMethod('DrainContractMessageQueue', (...params) => {
        if (!this._rpcCallerIsOperator(params)) {
          return { type: 'DrainContractMessageQueueResult', status: 'error', message: 'adminToken required' };
        }
        const p = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const address = p.address || p.peerId || p.peer || params[0];
        if (!address || typeof address === 'object') {
          return { type: 'DrainContractMessageQueueResult', status: 'error', message: 'address or peerId required' };
        }
        const result = this._drainContractMessageQueueToPeer(String(address), {
          limitPerContract: p.limitPerContract
        });
        return Object.assign({ type: 'DrainContractMessageQueueResult', status: 'ok' }, result);
      });

      this.http._registerMethod('ListPeers', async (...params) => {
        // For the UI we return the same shape as GetNetworkStatus
        // so the bridge/networkStatus wiring can remain consistent.
        await this._collectBitcoinStatus({ force: false }).catch(() => {});
        const status = buildNetworkStatus();
        return fitHubNetworkStatus(this._rpcCallerIsOperator(params) ? status : redactNetworkStatusForPublic(status), NETWORK_STATUS_MAX_BYTES);
      });

      this.http._registerMethod('GetWorkerStatus', (...params) => {
        const top = this._workQueue && this._workQueue.length ? this._workQueue[0] : null;
        return {
          type: 'GetWorkerStatusResult',
          status: 'success',
          strategy: this._normalizeWorkQueueStrategy(this._workQueueStrategy),
          strategies: Array.from(WORK_QUEUE_STRATEGIES),
          workerReady: !!this.worker,
          workers: Array.isArray(this.workers) ? this.workers.length : 0,
          queueLength: Array.isArray(this._workQueue) ? this._workQueue.length : 0,
          queueBusy: !!this._workQueueBusy,
          top: top
            ? {
                id: top.id,
                type: top.type,
                valueSats: Number(top.valueSats || 0),
                attempts: Number(top.attempts || 0),
                sourcePeer: top.sourcePeer || '',
                createdAt: top.createdAt || 0
              }
            : null
        };
      });

      this.http._registerMethod('GetNodeWealthSummary', async (...params) => {
        if (!this._rpcCallerIsOperator(params)) {
          return { type: 'GetNodeWealthSummaryResult', status: 'error', message: 'adminToken required' };
        }
        await this._collectBitcoinStatus({ force: false }).catch(() => {});
        const btc = this._state && this._state.content && this._state.content.services && this._state.content.services.bitcoin
          ? this._state.content.services.bitcoin.status || {}
          : {};
        const labelSummary = this._computeNodeWealthSummaryFromLabels();
        return {
          type: 'GetNodeWealthSummaryResult',
          status: 'success',
          wallet: {
            available: !!(btc && btc.available),
            network: btc && btc.network ? String(btc.network) : '',
            balanceBtc: Number(btc && btc.balance != null ? btc.balance : 0),
            balanceSats: Number.isFinite(Number(btc && btc.balanceSats)) ? Number(btc.balanceSats) : undefined,
            height: Number.isFinite(Number(btc && btc.height)) ? Number(btc.height) : undefined
          },
          labeledFlows: labelSummary
        };
      });

      this.http._registerMethod('ListWorkerQueue', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const offset = Math.max(0, Number(req.offset || 0) || 0);
        const limit = Math.max(1, Math.min(200, Number(req.limit || 50) || 50));
        const queue = Array.isArray(this._workQueue) ? this._workQueue : [];
        const rows = queue
          .slice(offset, offset + limit)
          .map((item) => ({
            id: item.id,
            type: item.type,
            sourcePeer: item.sourcePeer || '',
            valueSats: Number(item.valueSats || 0),
            attempts: Number(item.attempts || 0),
            createdAt: item.createdAt || 0,
            payload: item.payload || {}
          }));
        return {
          type: 'ListWorkerQueueResult',
          status: 'success',
          strategy: this._normalizeWorkQueueStrategy(this._workQueueStrategy),
          total: queue.length,
          offset,
          limit,
          items: rows
        };
      });

      this.http._registerMethod('RunWorkerQueueNow', async (...params) => {
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { type: 'RunWorkerQueueNowResult', status: 'error', message: 'adminToken required' };
        }
        await this._drainWorkQueue().catch(() => {});
        return {
          type: 'RunWorkerQueueNowResult',
          status: 'success',
          queueLength: Array.isArray(this._workQueue) ? this._workQueue.length : 0,
          queueBusy: !!this._workQueueBusy
        };
      });

      this.http._registerMethod('SetWorkerQueueStrategy', async (...params) => {
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { type: 'SetWorkerQueueStrategyResult', status: 'error', message: 'adminToken required' };
        }
        const requested = this._normalizeWorkQueueStrategy(req.strategy);
        if (!WORK_QUEUE_STRATEGIES.has(requested)) {
          return {
            type: 'SetWorkerQueueStrategyResult',
            status: 'error',
            message: 'invalid strategy',
            allowed: Array.from(WORK_QUEUE_STRATEGIES)
          };
        }
        const strategy = await this._setWorkQueueStrategy(requested);
        return {
          type: 'SetWorkerQueueStrategyResult',
          status: 'success',
          strategy,
          queueLength: Array.isArray(this._workQueue) ? this._workQueue.length : 0
        };
      });

      this.http._registerMethod('ClearWorkerQueue', (...params) => {
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { type: 'ClearWorkerQueueResult', status: 'error', message: 'adminToken required' };
        }
        const before = Array.isArray(this._workQueue) ? this._workQueue.length : 0;
        this._workQueue = [];
        this._workQueueById = new Set();
        return { type: 'ClearWorkerQueueResult', status: 'success', cleared: before };
      });

      this.http._registerMethod('DropWorkerQueueItem', (...params) => {
        const req = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const token = String(req.adminToken || req.token || '').trim();
        if (!this.setup.verifyAdminToken(token)) {
          return { type: 'DropWorkerQueueItemResult', status: 'error', message: 'adminToken required' };
        }
        const id = String(req.id || '').trim();
        if (!id) return { type: 'DropWorkerQueueItemResult', status: 'error', message: 'id required' };
        const before = Array.isArray(this._workQueue) ? this._workQueue.length : 0;
        this._workQueue = (this._workQueue || []).filter((item) => item && item.id !== id);
        this._workQueueById.delete(id);
        return {
          type: 'DropWorkerQueueItemResult',
          status: 'success',
          removed: before !== this._workQueue.length,
          queueLength: this._workQueue.length
        };
      });

      // When Hub needs more Fabric P2P connections, publish peering offer (gossiped until fulfilled).
      // Called from pushNetworkStatus and from periodic timer.
      const maybeBroadcastFabricPeeringOffer = () => {
        try {
          const connCount = Object.keys(this.agent.connections || {}).length;
          const agentConstraints = this.agent && this.agent.settings && this.agent.settings.constraints
            ? this.agent.settings.constraints
            : null;
          const maxPeers = (agentConstraints && agentConstraints.peers && agentConstraints.peers.max) || MAX_PEERS;
          if (connCount >= maxPeers || connCount === 0) return;
          const now = Date.now();
          const last = this._lastFabricPeeringOfferAt || 0;
          if (now - last < FABRIC_PEERING_OFFER_INTERVAL_MS) return;
          this._lastFabricPeeringOfferAt = now;
          const host = (this.settings.http && this.settings.http.hostname) || 'localhost';
          const port = this.agent.port || this.settings.port || 7777;
          const payload = {
            type: P2P_PEERING_OFFER,
            actor: { id: this.agent.identity.id },
            object: { slots: maxPeers - connCount, transport: 'fabric', host, port }
          };
          const p2pMsg = Message.fromLegacyBody(P2P_PEERING_OFFER, payload).signWithKey(this.agent.key);
          this.agent.relayFrom('_hub', p2pMsg);
        } catch (err) {
          console.error('[HUB] maybeBroadcastFabricPeeringOffer error:', err);
        }
      };

      // Push network status to all WebSocket clients when peer connections change
      const sendNetworkStatus = () => {
        this._pushNetworkStatusTimer = null;
        try {
          // Pushed to every WebSocket client, so always the public view.
          const status = fitHubNetworkStatus(redactNetworkStatusForPublic(buildNetworkStatus()), NETWORK_STATUS_MAX_BYTES);
          const msg = Message.fromVector(['JSONCall', JSON.stringify({
            method: 'JSONCallResult',
            params: [null, status]
          })]);
          if (this._fabricKey) msg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') {
            this.http.broadcast(msg);
          }
          maybeBroadcastFabricPeeringOffer();
        } catch (err) {
          console.error('[HUB] pushNetworkStatus error:', err);
        }
      };
      const pushNetworkStatus = () => {
        if (this._pushNetworkStatusTimer) return;
        this._pushNetworkStatusTimer = setTimeout(sendNetworkStatus, NETWORK_STATUS_PUSH_MS);
        if (typeof this._pushNetworkStatusTimer.unref === 'function') this._pushNetworkStatusTimer.unref();
      };
      // Expose for lifecycle cleanup.
      this._pushNetworkStatus = pushNetworkStatus;

      this.agent.on('connections:open', (ev) => {
        pushNetworkStatus();
        this._maybeRequestFabricSeedResync(ev);
        const addr = ev && (ev.address || ev.id);
        this._requestMainchainInventoryFromPeer(addr, 'connection-open').catch(() => {});
        try { this._requestDocumentInventoryFromPeer(addr, 'connection-open'); } catch (_) {}
      });
      this.agent.on('connections:close', pushNetworkStatus);
      this._bindContractMailboxEvents();

      // Push network status when WebRTC peers connect/disconnect
      this.http.on('webrtc:connection', pushNetworkStatus);
      this.http.on('webrtc:disconnect', pushNetworkStatus);

      // Periodic Fabric peering offer (when below max peers, even if connections don't change)
      this._fabricPeeringOfferIntervalId = setInterval(maybeBroadcastFabricPeeringOffer, FABRIC_PEERING_OFFER_INTERVAL_MS);

      // Keep configured peers (e.g. the playnet seed) and `redialPeers` connected; `peerRedialMs: 0` turns it off.
      // The first tick lands at a random point in the interval so a fleet of instances
      // started together doesn't handshake with a public Hub all at once.
      const peerRedialMs = this.settings.peerRedialMs == null ? 60000 : Number(this.settings.peerRedialMs);
      if (Number.isFinite(peerRedialMs) && peerRedialMs > 0) {
        const redialTick = () => this._refreshPeerHostAddresses()
          .catch(() => {})
          .then(() => this._redialConfiguredPeers());
        this._configuredPeerRedialTimer = setTimeout(() => {
          redialTick();
          this._configuredPeerRedialTimer = setInterval(redialTick, peerRedialMs);
          if (typeof this._configuredPeerRedialTimer.unref === 'function') this._configuredPeerRedialTimer.unref();
        }, Math.floor(Math.random() * peerRedialMs));
        if (typeof this._configuredPeerRedialTimer.unref === 'function') this._configuredPeerRedialTimer.unref();
      }

      // Collect delivered sales: once the buyer holds the key, an unclaimed HTLC only waits for their refund.
      // Also delivers confirmed sales the block hook missed (no ZMQ, or the buyer reconnected).
      this._inventoryHtlcClaimTimer = setInterval(() => {
        this._deliverConfirmedHtlcPayments()
          .catch(() => {})
          .then(() => this._claimDeliveredInventoryHtlcs())
          .catch(() => {});
      }, INVENTORY_HTLC_CLAIM_INTERVAL_MS);
      if (typeof this._inventoryHtlcClaimTimer.unref === 'function') this._inventoryHtlcClaimTimer.unref();

      // Set a node-local nickname for a peer (stored in this node's LevelDB peer registry).
      // When the target is this hub's own identity, also broadcast P2P_PEER_ALIAS (UTF-8 nickname).
      // Params: (idOrAddress: string, nickname: string|null) — id (public key) or address
      this.http._registerMethod('SetPeerNickname', (...params) => {
        if (!this._rpcCallerIsOperator(params)) return { status: 'error', message: 'adminToken required' };
        const idOrAddress = params[0] && (params[0].address || params[0].id || params[0]);
        const nickname = params[1] != null ? params[1] : (params[0] && params[0].nickname);
        if (!idOrAddress) return { status: 'error', message: 'id or address required' };
        try {
          const clean = nickname == null ? '' : String(nickname).trim().slice(0, 64);
          const registry = this.agent._state && this.agent._state.peers ? this.agent._state.peers : {};
          const addressToId = this.agent._addressToId || {};
          const key = registry[idOrAddress] ? idOrAddress : (addressToId[idOrAddress] || idOrAddress);
          const selfId = this.agent && this.agent.identity && this.agent.identity.id
            ? String(this.agent.identity.id)
            : '';
          const selfPub = this.agent && this.agent.key && this.agent.key.pubkey
            ? String(this.agent.key.pubkey)
            : '';
          const isSelf = key === selfId || key === selfPub ||
            String(idOrAddress) === selfId || String(idOrAddress) === selfPub ||
            String(idOrAddress) === 'self' || String(idOrAddress) === 'me';
          const nickPatch = peerNicknameRegistryPatch(key, clean || null, isSelf);
          if (nickPatch) this.agent._upsertPeerRegistry(key, nickPatch);
          if (isSelf && clean && typeof this.agent._announceAlias === 'function') {
            this.agent._announceAlias(clean);
          } else if (isSelf && clean) {
            const aliasMsg = Message.fromVector(['P2P_PEER_ALIAS', clean]).signWithKey(this.agent.key);
            this.agent.relayFrom('_hub', aliasMsg);
          }
          pushNetworkStatus();
          return { status: 'success', broadcastAlias: !!(isSelf && clean) };
        } catch (err) {
          console.error('[HUB] SetPeerNickname error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'failed' };
        }
      });

      // Get rich details for a peer (registry + live connection metadata).
      // Params: (idOrAddress: string | { id, address }) — id (public key) or address
      this.http._registerMethod('GetPeer', (...params) => {
        const input = params[0] && (params[0].address || params[0].id || params[0]);
        if (!input) return { status: 'error', message: 'id or address required' };

        const registry = this.agent && this.agent._state ? (this.agent._state.peers || {}) : {};
        const connections = this.agent ? (this.agent.connections || {}) : {};
        const known = this.agent && typeof this.agent.knownPeers !== 'undefined' ? this.agent.knownPeers : [];
        const addressToId = this.agent._addressToId || {};

        const knownList = Array.isArray(known) ? known : [];
        const entry = findFabricPeerRow(knownList, input);
        const id = entry ? entry.id : (registry[input] && registry[input].id) || input;
        const address = typeof this.agent._resolveToAddress === 'function'
          ? this.agent._resolveToAddress(input)
          : (entry && entry.address) || (registry[id] && registry[id].address) || input;
        const reg = registry[id] || registry[address] || null;
        const socket = connections[address] || null;

        const connection = socket ? {
          remoteAddress: socket.remoteAddress,
          remotePort: socket.remotePort,
          lastMessage: socket._lastMessage || null,
          alias: socket._alias || null,
          failureCount: socket._failureCount || 0
        } : null;

        const peer = {
          id,
          address: address || (reg && reg.address),
          status: socket ? 'connected' : ((entry && entry.status) || 'disconnected'),
          ...(entry || {}),
          registry: reg,
          connection
        };

        return {
          type: 'GetPeerResult',
          peer
        };
      });

      const bumpWebRtcMeshSession = (pid) => {
        const id = pid != null ? String(pid) : '';
        if (!id || !this.http.webrtcPeers.has(id)) return;
        const e = this.http.webrtcPeers.get(id);
        e.meshSessionCount = Math.max(0, (Number(e.meshSessionCount) || 0) + 1);
        e.meshLastAt = Date.now();
        this.http.webrtcPeers.set(id, e);
      };

      const decWebRtcMeshSession = (pid) => {
        const id = pid != null ? String(pid) : '';
        if (!id || !this.http.webrtcPeers.has(id)) return;
        const e = this.http.webrtcPeers.get(id);
        e.meshSessionCount = Math.max(0, (Number(e.meshSessionCount) || 0) - 1);
        e.meshLastAt = Date.now();
        this.http.webrtcPeers.set(id, e);
      };

      // Track when browsers establish direct WebRTC connections (updates GetNetworkStatus.peers mesh flags).
      this.http._registerMethod('WebRTCPeerConnected', (...params) => {
        const info = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const remote = info.remotePeerId != null ? String(info.remotePeerId) : (info.peerId != null ? String(info.peerId) : '');
        const selfId = info.selfPeerId != null ? String(info.selfPeerId) : (info.localPeerId != null ? String(info.localPeerId) : '');
        if (remote) bumpWebRtcMeshSession(remote);
        if (selfId) bumpWebRtcMeshSession(selfId);
        console.debug('[HUB] WebRTCPeerConnected:', { remote, selfId, direction: info.direction });
        pushNetworkStatus();
        return { status: 'success' };
      });

      // Track when browsers disconnect mesh data channels.
      this.http._registerMethod('WebRTCPeerDisconnected', (...params) => {
        const info = params[0] && typeof params[0] === 'object' ? params[0] : {};
        const remote = info.remotePeerId != null ? String(info.remotePeerId) : (info.peerId != null ? String(info.peerId) : '');
        const selfId = info.selfPeerId != null ? String(info.selfPeerId) : (info.localPeerId != null ? String(info.localPeerId) : '');
        if (remote) decWebRtcMeshSession(remote);
        if (selfId) decWebRtcMeshSession(selfId);
        console.debug('[HUB] WebRTCPeerDisconnected:', { remote, selfId });
        pushNetworkStatus();
        return { status: 'success' };
      });

      // Relay native WebRTC signaling messages between browser clients.
      // Relay native WebRTC signaling between browser clients: only to the
      // connection that registered the target id, and only from the connection
      // that registered the sender id, so SDP and ICE candidates (client IPs)
      // never reach other clients.
      this.http._registerMethod('SendWebRTCSignal', (context, ...params) => {
        const options = params[0] || {};
        const fromPeerId = options.fromPeerId;
        const toPeerId = options.toPeerId;
        const signal = options.signal;

        if (!fromPeerId || !toPeerId || !signal) {
          return { status: 'error', message: 'fromPeerId, toPeerId, and signal are required' };
        }

        try {
          const msg = Message.fromVector(['JSONCall', JSON.stringify({
            method: 'JSONCallResult',
            params: [null, { type: 'WebRTCSignal', fromPeerId, toPeerId, signal }]
          })]);
          return this._relayWebRtcSignal(context, String(fromPeerId), String(toPeerId), msg);
        } catch (err) {
          console.error('[HUB]', 'Error relaying WebRTC signal:', err);
          return { status: 'error', message: err.message || String(err) };
        }
      }, { withContext: true });

      // Relay messages received via WebRTC data channel to WebSocket clients (and Fabric P2P).
      // Two P2P_RELAY body layouts (intentional):
      //   • Hub↔browser WS — JSON { original, originalType, hops } (Bridge + hop UI)
      //   • Fabric TCP Peer — raw inner Message bytes (@fabric/core Peer._handleFabricMessage)
      // Include BitcoinBlock so browser mesh can forward chain-head summaries to Fabric P2P via the hub (same shape as ZMQ-driven gossip).
      // CONTRACT_MESSAGE / fabric-message: author-signed AMP bytes (MessageReceipt,
      // GroupChat, …) fan out to Fabric TCP without hub re-signing.
      const RELAYABLE_ORIGINAL_TYPES = [
        'P2P_CHAT_MESSAGE',
        'P2P_PEER_GOSSIP',
        P2P_PEER_GOSSIP,
        'P2P_PEERING_OFFER',
        P2P_PEERING_OFFER,
        'P2P_PEER_ALIAS',
        P2P_PEER_ALIAS,
        'fabric-message',
        'CONTRACT_MESSAGE',
        'P2P_CONTRACT_MESSAGE',
        'BitcoinBlock'
      ];
      this.http._registerMethod('RelayFromWebRTC', (...params) => {
        const body = params[0] || params;
        const fromPeerId = body && body.fromPeerId ? String(body.fromPeerId) : null;
        const envelope = body && body.envelope ? body.envelope : null;

        if (!fromPeerId || !envelope || typeof envelope !== 'object') {
          return { status: 'error', message: 'fromPeerId and envelope (object) are required' };
        }

        const original = envelope.original;
        const originalType = envelope.originalType || 'P2P_CHAT_MESSAGE';
        const hops = Array.isArray(envelope.hops) ? envelope.hops : [];

        if (hops.length >= WEBRTC_RELAY_MAX_HOPS) {
          return { status: 'error', message: `relay hop limit exceeded (max ${WEBRTC_RELAY_MAX_HOPS})` };
        }

        const now = Date.now();
        const windowMs = 1000;
        let rate = this._webrtcRelayRate.get(fromPeerId);
        if (!rate || now - rate.windowStart >= windowMs) {
          rate = { count: 0, windowStart: now };
        }
        rate.count += 1;
        this._webrtcRelayRate.set(fromPeerId, rate);
        if (rate.count > WEBRTC_RELAY_MAX_PER_SEC) {
          return { status: 'error', message: 'relay rate limit exceeded' };
        }

        if (!original || (typeof original !== 'string' && !Buffer.isBuffer(original))) {
          return { status: 'error', message: 'envelope.original (string or Buffer) required' };
        }
        if (!RELAYABLE_ORIGINAL_TYPES.includes(originalType)) {
          return { status: 'error', message: `originalType not relayable: ${originalType}` };
        }

        try {
          const relayPayload = {
            original: typeof original === 'string' ? original : original.toString('base64'),
            originalType,
            hops: [...hops, { from: fromPeerId, at: now }]
          };
          // Browser path: keep JSON hops envelope for Bridge.
          const relayMsg = Message.fromVector(['P2P_RELAY', JSON.stringify(relayPayload)]);
          if (this._fabricKey) relayMsg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') {
            this.http.broadcast(relayMsg);
          }
          // Peer mesh path: raw inner Message bytes (preserves fabric-message signatures).
          const signKey = (this.agent && this.agent.key) || this._fabricKey;
          const innerBuf = buildInnerWireBuffer(original, originalType, signKey);
          const p2pRelay = wrapPeerP2pRelay(innerBuf, signKey);
          this.agent.relayFrom('_webrtc', p2pRelay);
          return { status: 'success' };
        } catch (err) {
          console.error('[HUB] RelayFromWebRTC error:', err);
          return { status: 'error', message: err && err.message ? err.message : 'relay failed' };
        }
      });

      const persistIncomingDocument = async (doc, origin) => {
        const docId = String((doc && doc.id) || '').trim();
        if (!docId || /[\\/]/.test(docId) || docId.includes('..')) {
          console.warn('[HUB] Dropping incoming file with unsafe id:', docId);
          return;
        }
        const incomingBuffer = Buffer.from(doc.contentBase64, 'base64');
        if (this._validateDocumentSize(incomingBuffer)) {
          console.warn('[HUB] Dropping incoming file (too large):', doc.id);
          return;
        }
        if (looksLikeBulkSecurityAdvisory(doc) || looksLikeBulkSecurityAdvisory(incomingBuffer)) {
          console.warn('[HUB] Dropping bulk security-advisory document:', doc && (doc.name || doc.id));
          return;
        }

        const ownListing = this._state.content && this._state.content.collections &&
          this._state.content.collections.documents &&
          this._state.content.collections.documents[docId];
        const held = !!this.fs.readFile(`documents/${docId}.json`);
        if (held && (ownListing || documentContentKey.readContentKey(this.fs, docId))) {
          console.warn('[HUB] Dropping incoming file for a document this Hub lists or sealed:', docId);
          return;
        }
        if (!this._admitIncomingFile(docId, incomingBuffer.length, origin && origin.name)) {
          console.warn('[HUB] Dropping incoming file over the receive budget:', docId, origin && origin.name);
          return;
        }

        const normalized = {
          id: doc.id,
          name: doc.name || 'received',
          mime: doc.mime || 'application/octet-stream',
          size: doc.size,
          sha256: doc.sha256 || doc.id,
          contentBase64: doc.contentBase64,
          created: doc.created || new Date().toISOString(),
          receivedFrom: origin && origin.name,
          ...(doc.merkleRootHex ? { merkleRootHex: doc.merkleRootHex } : {}),
          ...(doc.htlcFileV1 ? { htlcFileV1: doc.htlcFileV1 } : {}),
          ...(doc.sealedBatch && Array.isArray(doc.parts) ? { parts: doc.parts } : {})
        };

        if (normalized.parts) {
          await this.fs.publish(`documents/${normalized.id}.batches`, {
            type: 'DocumentBlobBatch',
            documentId: normalized.id,
            batches: [doc.sealedBatch]
          });
        }
        await this.fs.publish(`documents/${normalized.id}.json`, normalized);
        const waiting = this._pendingHtlcReveals && this._pendingHtlcReveals.get(normalized.id);
        if (waiting && normalized.htlcFileV1 && Date.now() - waiting.at < 10 * 60 * 1000) {
          await this._acceptHtlcKeyReveal(waiting.reveal).catch(() => false);
        }
        this._state.documents = this._state.documents || {};
        this._state.documents[normalized.id] = {
          id: normalized.id,
          sha256: normalized.sha256,
          name: normalized.name,
          mime: normalized.mime,
          size: normalized.size,
          created: normalized.created
        };
        // Provenance sent ahead of the file (DocumentProvenance) names its version.
        const contractRow = this.documentContracts ? this.documentContracts.contractFor(normalized.id) : null;
        if (contractRow) {
          const view = this.documentContracts.get(contractRow.contractId);
          const rev = view ? view.revisions.concat(view.forks).find((r) => r.frameId === contractRow.frameId) : null;
          if (rev) {
            await this._applyDocumentContractFields(normalized.id, {
              contractId: contractRow.contractId,
              revision: rev.revision,
              parent: rev.previousDocumentIdentifier,
              sha256: rev.sha256,
              merkleRootHex: rev.merkleRootHex
            }).catch(() => false);
          }
        }
        if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
        const payload = JSON.stringify({ type: 'P2P_FILE_SEND', object: normalized });
        // Browser broadcast; `FileMessage` was never registered (always P2P_BASE_MESSAGE).
        const msg = Message.fromVector(['P2P_BASE_MESSAGE', payload]);
        if (this._fabricKey) msg.signWithKey(this._fabricKey);
        if (typeof this.http.broadcast === 'function') this.http.broadcast(msg);
        this.recordActivity({
          type: 'Receive',
          object: {
            type: 'Document',
            id: normalized.id,
            name: normalized.name,
            mime: normalized.mime || 'application/octet-stream',
            size: normalized.size,
            sha256: normalized.sha256 || normalized.id,
            receivedFrom: normalized.receivedFrom || (origin && origin.name)
          }
        });
        this._maybeRepublishHeldDocumentsFromMarket([normalized.id]).catch((republishErr) => {
          if (this.settings && this.settings.debug) {
            console.warn('[HUB] document market republish after receive failed:', republishErr && republishErr.message ? republishErr.message : republishErr);
          }
        });
      };

      // Broadcast chat messages received from the P2P network to UI clients.
      // Peer emits ({ text }, { origin, signer }) for first-class UTF-8 P2P_CHAT_MESSAGE.
      this.agent.on('chat', (chat, meta = {}) => {
        try {
          const originPeer = (meta && meta.origin && meta.origin.name)
            ? String(meta.origin.name)
            : (chat && chat._origin ? String(chat._origin) : '');
          const defaultActorId = (this.agent && this.agent.identity && this.agent.identity.id)
            ? String(this.agent.identity.id)
            : 'unknown';
          const normalized = normalizeP2pChatMessage(chat, {
            defaultActorId,
            signer: meta && meta.signer ? meta.signer : null
          });
          if (!normalized) return;

          // Relay HTLC_KEY_REVEAL toward deliveryFabricId (same hop shape as inventory file relay).
          // Reveals carry key material: relay only — never cache or fan out to WS clients.
          let isKeyReveal = false;
          try {
            const text = (normalized.object && typeof normalized.object.content === 'string')
              ? normalized.object.content.trim()
              : '';
            if (text.startsWith('{')) {
              const reveal = JSON.parse(text);
              if (reveal && reveal.type === 'HTLC_KEY_REVEAL') isKeyReveal = true;
              const selfFabricId = this.agent && this.agent.identity ? String(this.agent.identity.id) : '';
              if (isKeyReveal && (!reveal.deliveryFabricId || String(reveal.deliveryFabricId).trim() === selfFabricId)) {
                this._acceptHtlcKeyReveal(reveal).catch((revealErr) => {
                  console.warn('[HUB] HTLC_KEY_REVEAL store failed:', revealErr && revealErr.message ? revealErr.message : revealErr);
                });
              }
              if (isKeyReveal && reveal.deliveryFabricId && reveal.preimageHex) {
                const destId = String(reveal.deliveryFabricId).trim();
                const selfId = this.agent && this.agent.identity && this.agent.identity.id
                  ? String(this.agent.identity.id)
                  : '';
                if (destId && destId !== selfId) {
                  let ttl = Number(reveal.fileRelayTtl);
                  if (!Number.isFinite(ttl) || ttl <= 0) ttl = INVENTORY_FILE_RELAY_TTL;
                  ttl = Math.min(16, Math.max(0, Math.round(ttl) - 1));
                  if (ttl > 0) {
                    const nextAddr = this._resolvePeerAddress(destId);
                    if (nextAddr && this.agent.connections[nextAddr] && nextAddr !== originPeer) {
                      this._sendHtlcKeyRevealToPeer(nextAddr, {
                        settlementId: reveal.settlementId,
                        documentId: reveal.documentId,
                        preimageHex: reveal.preimageHex,
                        paymentHashHex: reveal.paymentHashHex
                      }, { deliveryFabricId: destId, fileRelayTtl: ttl });
                    }
                  }
                }
              }
            }
          } catch (_) { /* ignore relay parse errors */ }
          if (isKeyReveal) return;

          this._ingestOfferFromChatMessage(normalized, originPeer);
          this._cacheChatMessage(normalized);
          if (this.settings && this.settings.debug) {
            try {
              console.log('[HUB:CHAT]', JSON.stringify(normalized));
            } catch (e) {
              console.log('[HUB:CHAT]', normalized);
            }
          }

          const payload = JSON.stringify(normalized);
          const msg = Message.fromVector(['ChatMessage', payload]);
          if (this._fabricKey) msg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') {
            this.http.broadcast(msg);
          }
        } catch (err) {
          console.error('[HUB] Failed to broadcast chat message:', err);
        }
      });

      // Mesh nickname announcements (P2P_PEER_ALIAS UTF-8 body).
      this.agent.on('peerAlias', (ev) => {
        try {
          const alias = ev && ev.alias != null ? String(ev.alias).trim().slice(0, 64) : '';
          const signer = ev && ev.signer ? String(ev.signer) : null;
          if (!alias || !signer) return;
          const aliasPatch = peerMeshAliasRegistryPatch(signer, alias);
          if (aliasPatch && typeof this.agent._upsertPeerRegistry === 'function') {
            this.agent._upsertPeerRegistry(signer, aliasPatch);
          }
          const payload = JSON.stringify({
            type: 'P2P_PEER_ALIAS',
            actor: { id: signer },
            object: { name: alias }
          });
          const msg = Message.fromVector(['GenericMessage', payload]);
          if (this._fabricKey) msg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') this.http.broadcast(msg);
          if (typeof pushNetworkStatus === 'function') pushNetworkStatus();
        } catch (err) {
          console.error('[HUB] Failed to broadcast peer alias:', err);
        }
      });

      // Contract namespace events (CONTRACT_PUBLISH / CONTRACT_MESSAGE).
      // CONTRACT_PUBLISH → pending tracked application contract (operator Accept
      // seals into Beacon `payload.contracts` state root). CONTRACT_MESSAGE is
      // queued as opaque AMP hex (hub-blind; no seal open) for later relay.
      this._contractNamespaces = this._contractNamespaces || new Set();
      this._contractMessageCounts = this._contractMessageCounts || Object.create(null);
      this.agent.on('sidechain:patch', (ev) => {
        Promise.resolve()
          .then(() => this._ingestSidechainPatchFromPeer(ev || {}))
          .catch((err) => {
            if (this.settings && this.settings.debug) {
              console.error('[HUB:SIDECHAIN] peer patch ingest failed:', err && err.message ? err.message : err);
            }
          });
      });
      this.agent.on('federation:sign-request', (ev) => {
        Promise.resolve()
          .then(() => this._ingestFederationSignRequestFromPeer(ev || {}))
          .catch((err) => {
            console.warn('[HUB:BEACON] peer FederationSignRequest failed:', err && err.message ? err.message : err);
          });
      });
      this.agent.on('federation:sign-response', (ev) => {
        Promise.resolve()
          .then(() => this._ingestFederationSignResponseFromPeer(ev || {}))
          .catch((err) => {
            console.warn('[HUB:BEACON] peer FederationSignResponse failed:', err && err.message ? err.message : err);
          });
      });
      this.agent.on('contract:publish', (ev) => {
        const contract = ev && ev.contract ? String(ev.contract) : null;
        if (!contract) return;
        if (this.documentContracts && isDocumentContractDefinition(ev.object)) {
          // Editable documents keep their own history; they are not tracked applications.
          if (ev.wireMessage) {
            this.documentContracts.ingestFrame(ev.wireMessage).catch((err) => {
              if (this.settings && this.settings.debug) console.error('[HUB:DOCUMENTS] contract publish ingest failed:', err && err.message ? err.message : err);
            });
          }
          return;
        }
        const firstSeen = !this._contractNamespaces.has(contract);
        if (firstSeen) this._contractNamespaces.add(contract);
        Promise.resolve()
          .then(async () => {
            await this._recordTrackedContractPublish(ev || {});
            if (firstSeen) {
              await this._appendFabricMessage('ContractPublish', {
                contract,
                signer: (ev && ev.signer) || null,
                name: (ev && ev.object && ev.object.name) || null
              });
            }
          })
          .catch((err) => {
            if (this.settings && this.settings.debug) console.error('[HUB] contract:publish record failed:', err && err.message ? err.message : err);
          });
      });
      this.agent.on('contract:message', (ev) => {
        const contract = ev && ev.contract ? String(ev.contract) : null;
        if (!contract) return;
        this._contractMessageCounts[contract] = (this._contractMessageCounts[contract] || 0) + 1;
        try {
          this._enqueueOpaqueContractMessage(ev || {});
        } catch (err) {
          if (this.settings && this.settings.debug) {
            console.error('[HUB:QUEUE] enqueue failed:', err && err.message ? err.message : err);
          }
        }
        try {
          const body = (ev && ev.object) || {};
          const t = body.type || body['@type'];
          if (t === 'AvailabilityCommitment' || t === 'AvailabilityResponse' || t === 'FraudProof' || t === 'DepositPenaltyPreSig') {
            const ch = this._getChallengeService();
            // Timelocked non-response proofs need the deposit outpoint looked up on chain.
            if (ch) Promise.resolve(ch.ingestContractMessageAsync(body)).catch(() => {});
          }
          if (typeof t === 'string' && t.startsWith('Channel')) {
            const market = this._getMarketService();
            if (market) market.ingestChannelMessage(body, { sellerId: ev && ev.signer ? String(ev.signer) : undefined });
          }
          const appointment = (body.object && body.object.type === Watchtower.TYPE)
            ? body.object
            : (body.type === Watchtower.TYPE ? body : null);
          if (appointment && (!body.contract || body.contract === Watchtower.CONTRACT_ID || body.type === Watchtower.TYPE)) {
            this._acceptWatchtowerAppointment(appointment);
          }
          if (this.coinjoin && this.coinjoin.ownsContractMessage(body)) {
            this.coinjoin.handleContractMessage(body).catch(() => {});
          }
          if (this.documentContracts && t === DOCUMENT_REVISION_TYPE && ev && ev.wireMessage) {
            this.documentContracts.ingestFrame(ev.wireMessage).catch(() => {});
          }
          if (this.federations && this.federations.ownsContractMessage(body) && ev && ev.signer) {
            const frame = ev.wireMessage || (ev.messageHex ? `fabric:${ev.messageHex}` : null);
            if (frame) {
              try {
                this.federations.recordFrame(frame);
              } catch (_) { /* not kept: unknown federation or not from a member */ }
            }
            this.federations.handleContractMessage(body, String(ev.signer));
          }
        } catch (_) { /* ignore malformed contract messages */ }
        if (this.settings && this.settings.debug) {
          const body = (ev && ev.object) || {};
          console.log('[HUB:CONTRACT]', contract, body.type || null, 'count=', this._contractMessageCounts[contract]);
        }
      });

      // BitcoinBlock gossip is relayed peer-to-peer in @fabric/core Peer; no WebSocket fan-out unless we add a subscription later.
      this.agent.on('bitcoinBlock', ({ message, origin, object }) => {
        const from = origin && origin.name ? origin.name : '';
        const parsed = object && typeof object === 'object' ? object : null;
        if (this.settings && this.settings.debug) {
          console.debug('[HUB:P2P] BitcoinBlock from', from || '?', parsed || (message && message.data));
        }
        if (parsed && typeof parsed === 'object' && parsed.tip) {
          this._getBlockRelay().onGossip(parsed, from);
          this._ingestP2pBitcoinBlockForFabricLog(parsed, from).catch(() => {});
        }
      });

      // Point-to-point compact block relay bodies (never mesh-flooded by core Peer).
      this.agent.on('generic', ({ type, body, origin }) => {
        if (type === DOCUMENT_PROVENANCE_TYPE) {
          this._ingestDocumentProvenanceEnvelope(body, origin).catch(() => {});
          return;
        }
        const relay = this._getBlockRelay();
        if (!relay.owns(type) || !origin || !origin.name) return;
        relay.handleMessage(body, origin.name).catch(() => {});
      });

      // Fabric P2P ChainSyncRequest: inventory exchange + replay BitcoinBlock messages from this hub's log.
      this.agent.on('chainSyncRequest', (ev) => {
        const originConn = ev && ev.origin && ev.origin.name;
        const object = ev && ev.object && typeof ev.object === 'object' ? ev.object : {};
        if (!originConn) return;
        this._fabricPeerResyncRespondToRequest(originConn, object).catch((err) => {
          console.error('[HUB] chainSyncRequest handler error:', err && err.stack ? err.stack : err);
        });
      });

      // Broadcast P2P_PEER_GOSSIP and P2P_PEERING_OFFER from Fabric P2P to WebSocket clients.
      // Enables cross-cluster discovery for WebRTC and Fabric peers.
      const broadcastPeeringMessage = (ev) => {
        try {
          const message = ev && ev.message;
          if (!message || typeof message !== 'object') return;
          const payload = JSON.stringify(message);
          const msg = Message.fromVector(['GenericMessage', payload]);
          if (this._fabricKey) msg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') {
            this.http.broadcast(msg);
          }
        } catch (err) {
          console.error('[HUB] Failed to broadcast peering message:', err);
        }
      };
      this.agent.on('peeringGossip', broadcastPeeringMessage);
      this.agent.on('peeringOffer', broadcastPeeringMessage);

      // Handle files received from peers via P2P_FILE_SEND. Store and broadcast to clients.
      // Per-blob frames are verified and reassembled by the core Peer (Tree root + contentSha256).
      this.agent.on('file', async ({ message, origin, status, buffer, merkleRootHex, error }) => {
        try {
          const obj = message && message.object;
          const treeFrame = documentFileShare.isFileShareFrame(obj);
          if (!obj || (!treeFrame && (!obj.contentBase64 || !obj.id))) return;

          const myFabricId = this.agent.identity && this.agent.identity.id ? String(this.agent.identity.id) : '';
          if (inventoryRelay.shouldForwardP2pFileChunk(obj, myFabricId)) {
            const deliveryFabricId = String(obj.deliveryFabricId).trim();
            const nextTtl = inventoryRelay.decrementedFileRelayTtl(obj, 16);
            if (nextTtl === null) {
              console.warn('[HUB] P2P_FILE_SEND relay: TTL exhausted or missing');
              return;
            }
            const nextAddr = this._resolvePeerAddress(deliveryFabricId);
            const originAddr = origin && origin.name;
            if (nextAddr && this.agent.connections[nextAddr] && String(nextAddr) !== String(originAddr)) {
              try {
                const fwdObj = { ...obj, fileRelayTtl: nextTtl };
                const fwd = { type: 'P2P_FILE_SEND', actor: message.actor, object: fwdObj };
                this._sendMessageToPeer(nextAddr, Message.fromLegacyBody('P2P_FILE_SEND', fwd));
              } catch (relayErr) {
                console.warn('[HUB] P2P_FILE_SEND relay failed:', relayErr && relayErr.message ? relayErr.message : relayErr);
              }
            } else {
              console.warn('[HUB] P2P_FILE_SEND relay: next hop unavailable for', deliveryFabricId);
            }
            return;
          }

          if (treeFrame) {
            if (status === 'reject') {
              console.warn('[HUB] Dropping P2P_FILE_SEND blob:', obj.name, error);
              return;
            }
            const transferKey = documentFileShare.sealedTransferKey(origin && origin.name, obj);
            const sealedPart = documentFileShare.fileShareSealedPart(obj);
            if (sealedPart) {
              if (!this._incomingSealedParts) this._incomingSealedParts = documentFileShare.createSealedPartCollector();
              this._incomingSealedParts.note(transferKey, sealedPart);
            }
            if (status !== 'complete' || !Buffer.isBuffer(buffer)) return;
            const sealedParts = sealedPart ? this._incomingSealedParts.take(transferKey) : undefined;
            const received = documentFileShare.receivedFileShareDocument(obj, buffer, merkleRootHex, sealedParts);
            // A per-blob copy without every blob's wrap could never open, and it would
            // replace a sealed copy still waiting for its key reveal.
            if (documentFileShare.isPerBlobHeader(received.htlcFileV1) && !(received.sealedBatch && Array.isArray(received.parts))) {
              console.warn('[HUB] Dropping per-blob file without sealed parts:', received.id);
              return;
            }
            await persistIncomingDocument(received, origin);
            return;
          }

          // Legacy whole-file frame (only files small enough to fit one AMP body ever arrive).
          if (obj.part && Number(obj.part.total) > 1) {
            console.warn('[HUB] Dropping legacy multi-part P2P_FILE_SEND chunk:', obj.id);
            return;
          }
          await persistIncomingDocument(obj, origin);
        } catch (err) {
          console.error('[HUB] Failed to handle received file:', err);
        }
      });

      // Handle inventory requests from peers and respond with local inventory.
      this.agent.on('inventory', async ({ message, origin }) => {
        try {
          if (!message || !message.object) return;
          const kind = String(message.object.kind || '').trim().toLowerCase();
          if (!kind) return;

          const logicalSeller = message.target != null ? String(message.target).trim() : '';
          const myId = this.agent.identity && this.agent.identity.id;
          if (logicalSeller && myId && logicalSeller !== myId) {
            let ttl = Number(message.object.inventoryRelayTtl);
            if (!Number.isFinite(ttl)) ttl = 6;
            if (ttl <= 0) {
              console.warn('[HUB] INVENTORY_REQUEST dropped: relay TTL exhausted');
              return;
            }
            const forwardAddr = this._resolvePeerAddress(logicalSeller);
            const originAddr = origin && (origin.name || origin.address || origin.id);
            if (
              forwardAddr && this.agent.connections[forwardAddr] &&
              String(forwardAddr) !== String(originAddr)
            ) {
              try {
                const fwd = {
                  type: message.type,
                  actor: message.actor,
                  target: message.target,
                  object: { ...message.object, inventoryRelayTtl: ttl - 1 }
                };
                this._sendGenericFabricEnvelopeToPeer(forwardAddr, fwd);
                if (this.settings && this.settings.debug) {
                  console.debug('[HUB] INVENTORY_REQUEST relayed toward', logicalSeller, 'via', forwardAddr);
                }
              } catch (relayErr) {
                console.warn('[HUB] INVENTORY_REQUEST relay failed:', relayErr && relayErr.message ? relayErr.message : relayErr);
              }
              return;
            }
            // Relay target not connected yet (common while multiple peers connect at once); drop quietly.
            return;
          }

          const targetId = message.actor && message.actor.id;
          let items = [];
          if (kind === 'documents') {
            items = this._collectLocalDocumentInventoryItems();
          } else if (kind === 'mainchain') {
            const summary = await this._collectLocalMainchainInventorySummary();
            if (summary) items = [summary];
          } else if (kind === 'mainchain-blocks') {
            const bitcoin = this._getBitcoinService();
            const requested = Array.isArray(message.object.hashes) ? message.object.hashes : [];
            const hashes = [...new Set(requested
              .map((h) => String(h || '').trim().toLowerCase())
              .filter((h) => this._isHex64(h)))].slice(0, 32);
            if (bitcoin && typeof bitcoin._makeRPCRequest === 'function') {
              for (const hash of hashes) {
                try {
                  const blockHex = await bitcoin._makeRPCRequest('getblock', [hash, 0]);
                  let height = undefined;
                  try {
                    const header = await bitcoin._makeRPCRequest('getblockheader', [hash]);
                    if (header && Number.isFinite(Number(header.height))) height = Number(header.height);
                  } catch (_) {}
                  if (typeof blockHex === 'string' && blockHex.trim()) {
                    items.push({
                      hash,
                      hex: blockHex.trim(),
                      ...(Number.isFinite(height) ? { height } : {})
                    });
                  }
                } catch (_) {}
              }
            }
          } else {
            return;
          }

          const originConn = origin && (origin.name || origin.address || origin.id);
          const requesterFabricId = message.actor && message.actor.id;
          let htlcDirectConn = null;
          let relayReturnHop = null;
          if (originConn && requesterFabricId && this._originConnectionIsFabricPeer(originConn, requesterFabricId)) {
            htlcDirectConn = originConn;
          } else if (originConn) {
            relayReturnHop = originConn;
          }
          if (kind === 'documents') {
            items = await this._attachHtlcToInventoryItems(items, message, htlcDirectConn, requesterFabricId, relayReturnHop);
          }

          const originAddress = originConn;
          for (const responsePayload of this._inventoryResponsePayloads(kind, items, targetId, originAddress)) {

            if (originAddress && this.agent.connections[originAddress]) {
              this._sendGenericFabricEnvelopeToPeer(originAddress, responsePayload);
            } else {
              // The requester is not a direct peer: write the reply to every peer.
              try {
                const buf = Message.fromVector(['GenericMessage', JSON.stringify(responsePayload)]).signWithKey(this.agent.key).toBuffer();
                for (const sock of Object.values(this.agent.connections || {})) {
                  if (sock && typeof sock._writeFabric === 'function') sock._writeFabric(buf);
                }
              } catch (e) {
                console.warn('[HUB] Could not broadcast inventory reply:', e);
              }
            }

            // Also broadcast the inventory response to all WebSocket clients so
            // browser Bridges can update their per-peer inventories.
            try {
              const payload = JSON.stringify(responsePayload);
              const wsMsg = Message.fromVector(['GenericMessage', payload]);
              if (this._fabricKey) wsMsg.signWithKey(this._fabricKey);
              if (typeof this.http.broadcast === 'function') {
                this.http.broadcast(wsMsg);
              }
            } catch (broadcastErr) {
              console.error('[HUB] Failed to broadcast inventory response to clients:', broadcastErr);
            }
          }
        } catch (err) {
          console.error('[HUB] Failed to handle inventory request:', err);
        }
      });

      // When this node requested a remote inventory (or relays a response), Fabric delivers a document-offer response here.
      this.agent.on('inventoryResponse', async ({ message, origin, latencyMs, hops, signerPubkeyHex }) => {
        try {
          if (!message || !isDocumentInventoryResponseType(message.type) || !message.object) return;
          const kind = String((message.object && message.object.kind) || '').trim().toLowerCase();
          // Ranked chunk index + local RTT telemetry (also for L1 `offerBtc` replies without `kind`).
          if (this.market) {
            try {
              this.market.ingestInventoryResponse({ message, origin, latencyMs, hops, signerPubkeyHex });
            } catch (_) {}
          }
          if (!kind) return;
          if (!['documents', 'mainchain', 'mainchain-blocks'].includes(kind)) return;
          const obj = message.object && typeof message.object === 'object' ? message.object : null;
          const isFabricResync = !!(obj && obj.fabricResync);

          // ChainSync catalog sync: response is already on the correct TCP session — never treat `target`
          // as an HTLC relay hop. A strict buyerId !== myId check can drop the merge when id strings differ
          // (encoding/normalization) and hub 6 never lists the anchor's published doc.
          if (!isFabricResync) {
            const buyerId = message.target != null ? String(message.target).trim() : '';
            const rawMyId = this.agent.identity && this.agent.identity.id;
            const myId = rawMyId != null && String(rawMyId).trim() !== '' ? String(rawMyId).trim() : '';
            if (buyerId && myId && buyerId !== myId) {
              const nextAddr = this._resolvePeerAddress(buyerId);
              if (nextAddr && this.agent.connections[nextAddr]) {
                try {
                  this._sendGenericFabricEnvelopeToPeer(nextAddr, message);
                } catch (relayErr) {
                  console.warn('[HUB] INVENTORY_RESPONSE relay failed:', relayErr && relayErr.message ? relayErr.message : relayErr);
                }
              } else {
                console.warn('[HUB] INVENTORY_RESPONSE cannot relay to buyer', buyerId);
              }
              return;
            }
          }
          if (kind === 'documents' && obj && obj.fabricResync && Array.isArray(obj.items)) {
            try {
              this._mergeFabricResyncInventoryItems(obj.items);
            } catch (mergeErr) {
              console.error('[HUB] fabricResync inventory merge failed:', mergeErr && mergeErr.message ? mergeErr.message : mergeErr);
            }
          }
          if (kind === 'documents') {
            try {
              const saved = this._accumulatePeerDocumentInventory(message, origin);
              if (saved && saved.length) {
                const ids = saved.map((row) => row.documentId).filter(Boolean);
                this._maybeRepublishHeldDocumentsFromMarket(ids).catch((republishErr) => {
                  console.warn('[HUB] document market republish failed:', republishErr && republishErr.message ? republishErr.message : republishErr);
                });
              }
            } catch (accErr) {
              console.error('[HUB] document market accumulate failed:', accErr && accErr.message ? accErr.message : accErr);
            }
          }
          if (kind === 'mainchain' && Array.isArray(obj && obj.items) && obj.items.length) {
            const summary = obj.items[0] && typeof obj.items[0] === 'object' ? obj.items[0] : null;
            const peerHeight = summary && Number.isFinite(Number(summary.height)) ? Number(summary.height) : -1;
            const peerHashes = summary && Array.isArray(summary.recentHashes) ? summary.recentHashes : [];
            if (peerHeight >= 0) {
              const local = await this._collectLocalMainchainInventorySummary();
              const localHeight = local && Number.isFinite(Number(local.height)) ? Number(local.height) : -1;
              if (localHeight >= 0 && peerHeight > localHeight) {
                const missing = [];
                for (const h of peerHashes) {
                  const hash = String(h || '').trim().toLowerCase();
                  if (!this._isHex64(hash)) continue;
                  try {
                    const bitcoin = this._getBitcoinService();
                    if (!bitcoin || typeof bitcoin._makeRPCRequest !== 'function') break;
                    await bitcoin._makeRPCRequest('getblockheader', [hash]);
                  } catch (_) {
                    missing.push(hash);
                  }
                }
                if (missing.length) {
                  const from = origin && (origin.name || origin.address || origin.id)
                    ? (origin.name || origin.address || origin.id)
                    : (message.actor && message.actor.id);
                  this._enqueueWorkItem({
                    id: `mainchain:missing:${(message.actor && message.actor.id) || from || 'peer'}:${missing.join(',')}`,
                    type: 'document-offer-block-download',
                    sourcePeer: from || '',
                    valueSats: Number(summary && summary.rewardSats) > 0 ? Number(summary.rewardSats) : 1,
                    payload: { blockHashes: missing }
                  });
                  await this._requestMainchainBlocksFromPeer(from, missing);
                }
              }
            }
          }
          if (kind === 'mainchain-blocks' && Array.isArray(obj && obj.items) && obj.items.length) {
            await this._applyMainchainBlocksFromInventoryItems(obj.items);
            this._bitcoinStatusCache = { value: null, updatedAt: 0 };
            await this._collectBitcoinStatus({ force: true }).catch(() => null);
          }
          const payload = JSON.stringify(message);
          const wsMsg = Message.fromVector(['GenericMessage', payload]);
          if (this._fabricKey) wsMsg.signWithKey(this._fabricKey);
          if (typeof this.http.broadcast === 'function') this.http.broadcast(wsMsg);
        } catch (e) {
          console.error('[HUB] inventoryResponse fan-out failed:', e);
        }
      });
  }

  async _startPhase_listen () {
      await this.agent.start();
      await this.http.start();
      if (this.http && this.http.settings && this.http.settings.listen === false) return;
      const nodeServer = this.http && this.http.http;
      if (nodeServer) {
        const { waitForHttpServerListening } = require('../functions/fabricHttpRebind');
        await waitForHttpServerListening(nodeServer);
      }
  }

  async _startPhase_runtime () {
      // @fabric/http `start()` registers default RegisterWebRTCPeer / ListWebRTCPeers (JSON-RPC).
      // Re-bind Hub's mesh registry + candidate logic so POST /services/rpc does not use the stock handlers.
      this.http._registerMethod('RegisterWebRTCPeer', (context, ...params) => {
        const info = params[0] || {};
        const peerId = info.peerId;
        if (!peerId) return { status: 'error', message: 'peerId required' };
        const bound = this._bindWebRtcSignalConnection(String(peerId), context);
        if (!bound.ok) return { status: 'error', message: bound.message };

        console.debug('[HUB] RegisterWebRTCPeer:', peerId);

        // Ensures a registry entry for this peer id (Bridge registers on load);
        // augments metadata and lastSeen for ListWebRTCPeers / mesh discovery.
        const existing = this.http.webrtcPeers.get(peerId);
        const now = Date.now();
        if (existing) {
          existing.metadata = info.metadata || existing.metadata;
          existing.registeredAt = now;
          existing.lastSeen = now;
          this.http.webrtcPeers.set(peerId, existing);
        } else {
          this.http.webrtcPeers.set(peerId, {
            id: peerId,
            connectedAt: now,
            status: 'registered',
            metadata: info.metadata || {},
            registeredAt: now,
            lastSeen: now,
            meshSessionCount: 0
          });
        }
        const cur = this.http.webrtcPeers.get(peerId);
        if (cur && (cur.meshSessionCount == null || Number.isNaN(Number(cur.meshSessionCount)))) {
          cur.meshSessionCount = 0;
          this.http.webrtcPeers.set(peerId, cur);
        }

        if (typeof this._pushNetworkStatus === 'function') {
          this._pushNetworkStatus();
        }
        return { status: 'success', peerId };
      }, { withContext: true });

      this.http._registerMethod('ListWebRTCPeers', (...params) => {
        const options = params[0] || {};
        const excludeSelf = options.excludeSelf !== false;
        const requestingPeerId = options.peerId;
        const now = Date.now();
        const maxAgeMs = Number(this.settings.webrtcPeerMaxAgeMs || 2 * 60 * 1000);
        const maxCandidates = Number(this.settings.webrtcPeerCandidateLimit || 16);

        // Keep the requesting peer active while it continues polling.
        if (requestingPeerId && this.http.webrtcPeers.has(requestingPeerId)) {
          const self = this.http.webrtcPeers.get(requestingPeerId);
          self.lastSeen = now;
          if (!self.registeredAt) self.registeredAt = now;
          if (!self.connectedAt) self.connectedAt = now;
          this.http.webrtcPeers.set(requestingPeerId, self);
        }

        // Prune stale browser peer registrations so dead sessions do not crowd
        // candidate selection for active clients.
        for (const [id, entry] of this.http.webrtcPeers.entries()) {
          if (!entry || typeof entry !== 'object') {
            this.http.webrtcPeers.delete(id);
            continue;
          }
          const seenAt = Number(entry.lastSeen || entry.registeredAt || entry.connectedAt || 0);
          if (!seenAt || (now - seenAt) > maxAgeMs) {
            this.http.webrtcPeers.delete(id);
          }
        }

        const peers = this.http.webrtcPeerList || [];
        const filtered = excludeSelf && requestingPeerId
          ? peers.filter(p => p.id !== requestingPeerId)
          : peers;

        console.debug('[HUB] ListWebRTCPeers:', filtered.length, 'peers available');

        return {
          type: 'ListWebRTCPeersResult',
          peers: filtered
            .sort((a, b) => {
              const bSeen = Number(b.lastSeen || b.registeredAt || b.connectedAt || 0);
              const aSeen = Number(a.lastSeen || a.registeredAt || a.connectedAt || 0);
              return bSeen - aSeen;
            })
            .slice(0, maxCandidates)
            .map(p => ({
            id: p.id,
            peerId: p.id,
            connectedAt: p.connectedAt,
            lastSeen: Number(p.lastSeen || p.registeredAt || p.connectedAt || 0) || undefined,
            registeredAt: Number(p.registeredAt || p.connectedAt || 0) || undefined,
            status: p.status,
            metadata: p.metadata,
            meshSessionCount: Number(p.meshSessionCount || 0) || 0
          }))
        };
      });

      this._loadWorkQueueStrategyFromSettings();
      this._ensureWorker();
      if (!this._workQueueTimer) {
        this._workQueueTimer = setInterval(() => {
          this._drainWorkQueue().catch(() => {});
        }, 2000);
      }
      await this.startBeacon();
      this._startHeapTelemetry();
      await this._restartTor();

      // Local State
      this._state.status = 'STARTED';

      // Alert message
      await this.alert(`Hub HTTP service started.  Agent ID: ${this.id}`);

      return this;
  }

  async start () {
    try {
      applyManagedNodeBinariesToProcessEnv();
      const phases = resolveStartPhases(this);
      for (const phase of phases) {
        const fn = this[`_startPhase_${phase}`];
        if (typeof fn !== 'function') {
          throw new Error(`[HUB] missing start phase implementation: ${phase}`);
        }
        await runHubStartPhase(this, phase, fn);
      }
      return this;
    } catch (err) {
      console.error('[HUB:STARTUP:ERROR]', err && err.stack ? err.stack : err);
      throw err;
    }
  }

  /**
   * Stop the instance.
   * @returns {Hub} Instance of the {@link Hub}.
   */
  async stop () {
    if (this._stopPromise) return this._stopPromise;

    const stopWork = async () => {
      this._state.status = 'STOPPING';
      if (this.blockRelay) this.blockRelay.stop();

      // Detach network-status listeners and peering offer timer before stopping subsystems.
      if (this._fabricPeeringOfferIntervalId) {
        try {
          clearInterval(this._fabricPeeringOfferIntervalId);
          this._fabricPeeringOfferIntervalId = null;
        } catch (e) {}
      }
      if (this._configuredPeerRedialTimer) {
        // Either the jittered first-tick timeout or the interval; clearInterval clears both.
        clearInterval(this._configuredPeerRedialTimer);
        this._configuredPeerRedialTimer = null;
      }
      if (this._inventoryHtlcClaimTimer) {
        clearInterval(this._inventoryHtlcClaimTimer);
        this._inventoryHtlcClaimTimer = null;
      }
      if (this._bitcoinTxStatusTimer) {
        clearTimeout(this._bitcoinTxStatusTimer);
        this._bitcoinTxStatusTimer = null;
      }
      if (this._workQueueTimer) {
        try {
          clearInterval(this._workQueueTimer);
          this._workQueueTimer = null;
        } catch (e) {}
      }
      this._stopHeapTelemetry();
      if (this._pushNetworkStatusTimer) {
        clearTimeout(this._pushNetworkStatusTimer);
        this._pushNetworkStatusTimer = null;
      }
      this._unbindContractMailboxEvents();
      if (this._contractMessageQueueStore && typeof this._contractMessageQueueStore.flush === 'function') {
        try {
          this._contractMessageQueueStore.flush();
        } catch (e) {
          console.warn('[HUB] contract message queue flush failed:', e && e.message ? e.message : e);
        }
      }
      if (this._pushNetworkStatus) {
        try {
          this.agent.removeListener('connections:open', this._pushNetworkStatus);
          this.agent.removeListener('connections:close', this._pushNetworkStatus);
        } catch (e) {}
        try {
          this.http.removeListener('webrtc:connection', this._pushNetworkStatus);
          this.http.removeListener('webrtc:disconnect', this._pushNetworkStatus);
        } catch (e) {}
      }

      if (this.tor) {
        try {
          await this.tor.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Tor cleanly:', err && err.message ? err.message : err);
        }
        this.tor = null;
      }

      if (this.http && typeof this.http.stop === 'function') {
        try {
          await this.http.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop HTTP cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.agent && typeof this.agent.stop === 'function') {
        // Avoid late async peer-registry writes while the DB is closing.
        try {
          this.agent.settings.peersDb = null;
          if (this.agent._peerRegistrySaveScheduled) clearTimeout(this.agent._peerRegistrySaveScheduled);
          this.agent._peerRegistrySaveScheduled = null;
          if (typeof this.agent._savePeerRegistry === 'function') this.agent._savePeerRegistry = () => {};
        } catch (e) {}
        try {
          await this.agent.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Agent cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.beacon && typeof this.beacon.stop === 'function') {
        try {
          await this.beacon.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Beacon cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.market && typeof this.market.stop === 'function') {
        try {
          await this.market.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Market service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.lightning && typeof this.lightning.stop === 'function') {
        try {
          await this.lightning.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Lightning cleanly:', err && err.message ? err.message : err);
        }
        this.lightning = null;
      }

      if (this.bitcoin && typeof this.bitcoin.stop === 'function') {
        try {
          await this.bitcoin.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Bitcoin service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.payjoin && typeof this.payjoin.stop === 'function') {
        try {
          await this.payjoin.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Payjoin service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.coinjoin && typeof this.coinjoin.stop === 'function') {
        try {
          await this.coinjoin.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Coinjoin service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.delegation && typeof this.delegation.stop === 'function') {
        try {
          this.delegation.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop delegation cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.federations && typeof this.federations.stop === 'function') {
        try {
          await this.federations.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Federations service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.email && typeof this.email.stop === 'function') {
        try {
          await this.email.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Email service cleanly:', err && err.message ? err.message : err);
        }
      }

      if (this.chain && typeof this.chain.stop === 'function') {
        try {
          await this.chain.stop();
        } catch (err) {
          console.warn('[HUB] Failed to stop Chain cleanly:', err && err.message ? err.message : err);
        }
      }

      this._state.status = 'STOPPED';
      return this;
    };

    const timeoutMs = Math.max(1000, Number(this.settings.shutdownTimeoutMs || 10000));
    this._stopPromise = Promise.race([
      stopWork(),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`Hub stop timeout after ${timeoutMs}ms`)), timeoutMs);
      })
    ]).finally(() => {
      this._stopPromise = null;
    });

    return this._stopPromise;
  }

}

Hub.START_PHASES = HUB_START_PHASES;

module.exports = Hub;
