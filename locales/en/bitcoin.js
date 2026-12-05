'use strict';

const common = require('./common');

const { plural, sats } = common;

const FEATURE_VISIBILITY = 'Settings → Admin → Feature visibility';

/** Shared across the Bitcoin pages (dashboard, explorer, block, transaction, Lightning). */
const shared = {
  backToBitcoin: 'Bitcoin',
  backToBitcoinTitle: 'Back to the Bitcoin dashboard',
  openExplorer: 'Open explorer',
  openExplorerTitle: 'Recent blocks and mempool transactions',
  verifyPayment: 'Verify payment',
  verifyPaymentTitle: 'Check that this transaction pays an address',
  viewTransaction: 'View transaction',
  hashUnavailable: 'Hash unavailable',
  timeUnavailable: 'Time unavailable',
  amountUnavailable: 'Amount unavailable',
  notAvailable: 'Not available',
  unconfirmed: 'Unconfirmed',
  blockLine: (height, hash) => `#${height} · ${hash}`,
  confirmations: (n) => plural(n, 'confirmation'),
  transactions: (n) => plural(n, 'transaction'),
  bytes: (n) => `${n} bytes`,
  explorerRoutesOff: `Turn on Bitcoin — Block & transaction detail routes under ${FEATURE_VISIBILITY} to open blocks and transactions.`,
  /** UI-47: explorer empty state names where blocks come from and what to check. */
  noBlocks: {
    title: 'No blocks to show yet',
    body: 'The explorer lists blocks from this Fabric node’s Bitcoin Core node. The list stays empty while Bitcoin is off, while Bitcoin Core is starting or syncing, or when the Fabric node cannot reach it.',
    check: 'Check the Bitcoin status on the Bitcoin dashboard, then refresh this page.',
    regtest: 'On regtest, generate a block from the Bitcoin dashboard to start the chain.'
  },
  noMempool: 'No unconfirmed transactions in the mempool.'
};

/** UI-03: say plainly when Bitcoin is off or Bitcoin Core cannot be reached. */
const health = {
  checking: 'Checking…',
  running: (network) => (network ? `Running on ${network}` : 'Running'),
  off: 'Bitcoin is off',
  offHint: 'This Fabric node is not running a Bitcoin service. Chain data, the explorer, and the Fabric node wallet stay empty until an operator turns Bitcoin on.',
  starting: 'Bitcoin Core is starting',
  startingHint: 'Chain data appears once Bitcoin Core finishes starting. Refresh in a moment.',
  unreachable: 'Bitcoin Core is not reachable',
  unreachableHint: 'The Fabric node cannot reach its Bitcoin Core node, so chain data and balances may be missing or out of date. Check that Bitcoin Core is running, then refresh.',
  regtestHint: 'For local development, turn on managed regtest.',
  detail: (reason) => `Reported reason: ${reason}`
};

module.exports = {
  shared,
  health,

  home: {
    title: 'Bitcoin',
    toolbarLabel: 'Bitcoin tools',
    upstreamSettings: 'Upstream API settings',
    generateBlock: 'Generate block (regtest)',
    generateBlockTitle: 'Regtest: mine one block. The reward goes to the Fabric node wallet, not your wallet. Use the faucet to move coins to your receive address, then generate another block to confirm them.',
    faucetButton: 'Faucet (regtest)',
    faucetTitle: 'Get regtest coins from the Fabric node wallet at your receive address',
    payments: 'Payments',
    paymentsTitle: 'Send and receive from your wallet',
    invoices: 'Invoices',
    invoicesTitle: 'Create and manage invoices',
    resources: 'Bitcoin API',
    resourcesTitle: 'Browse Bitcoin resources and verify payments',
    crowdfundsButton: 'Crowdfunds',
    crowdfundsTitle: 'Taproot campaign vaults, donations, and Payjoin to a campaign',
    lightningButton: 'Lightning',
    lightningTitle: 'Open the Lightning page',
    explorer: 'Explorer',
    explorerTitle: 'Open the block explorer',
    nodeButton: 'Node',
    nodeButtonTitle: 'Open the Bitcoin node console: chain, mempool, peers, and raw transactions',

    nodeCard: {
      title: 'Bitcoin node',
      intro: 'Chain, mempool, network, Bitcoin Core peers, and raw transaction tools.',
      summary: (height, peers, mempool) => `Height ${height} · ${plural(peers, 'peer')}${mempool != null ? ` · ${plural(mempool, 'mempool transaction')}` : ''}.`,
      open: 'Open node console'
    },

    summary: {
      yours: 'Your wallet',
      yoursBody: 'belongs to your Fabric identity. It signs your payments and invoices and sets the balance in the top bar. See',
      walletSettings: 'Bitcoin wallet settings',
      hub: 'The Fabric node wallet',
      hubBody: (regtest) => `belongs to this Fabric node’s Bitcoin Core node. It ${regtest ? 'receives regtest mining rewards and ' : ''}is used for admin sends and Payjoin. It does not hold your keys.`,
      regtestLead: 'Regtest:',
      regtestBefore: 'generating a block adds coins to the Fabric node wallet only. To fund your wallet, use the',
      faucetLink: 'faucet',
      regtestAfter: 'or receive a payment, then generate a block to confirm it.'
    },

    wealth: {
      title: 'Wealth stack',
      body: 'Fabric contracts and documents · Payjoin deposits · Lightning channels',
      documents: 'Documents',
      peers: 'Peers'
    },

    deposits: {
      title: 'Deposits under management',
      body: 'Your keys stay in your browser wallet. The Fabric node manages shared flows, such as Lightning channels and Payjoin receive sessions, and may sign contract messages to settle them.',
      client: 'Your wallet (self-custody)',
      clientNote: 'Only your devices hold these keys.',
      hub: 'Fabric node wallet (operator)',
      hubNote: (regtest) => `Used by the Fabric node for ${regtest ? 'regtest mining, ' : ''}admin sends, and settlement.`,
      shared: 'Shared sessions (managed)',
      sharedNote: 'On-chain funds of the Lightning node: confirmed, unconfirmed, and immature.',
      payjoin: 'Payjoin sessions',
      payjoinActive: (n) => `${n} active`,
      payjoinAwaiting: (n) => `${n} waiting to complete.`,
      manageLightning: 'Manage Lightning channels',
      managePayjoin: 'Manage Payjoin sessions',
      walletBoundary: 'Your wallet and the Fabric node wallet'
    },

    upstreamMissing: {
      title: 'Upstream APIs are not set',
      body: 'Open Upstream API settings (the gear button) and add the explorer, payments, and Lightning URLs to load live data.'
    },

    unavailable: {
      identityNote: 'Your wallet can still show receive addresses while the payments API is up. Check the Fabric node logs and',
      admin: 'Admin'
    },

    checklist: {
      title: 'Operator deposit checklist',
      adminToken: (regtest) => `Save the admin token from first-time setup (Settings → Admin). You need it for ${regtest ? 'regtest block tools and Fabric node wallet sends' : 'Fabric node wallet sends and other admin actions'}.`,
      payjoinLead: 'Payjoin:',
      payjoin: `the Payjoin service must report available, and Bitcoin — Payments must be on under ${FEATURE_VISIBILITY}. Then create deposit sessions on the Payments page.`,
      payjoinDeveloper: 'Status: GET /services/payjoin (mirror /payments/payjoin). Capabilities include fabricProtocol: BIP78 receiver today, BIP77 async on the roadmap.',
      lightningLead: 'Lightning:',
      lightning: 'Service health shows Lightning once Core Lightning is set up (or a stub in development).'
    },

    refreshFailed: 'Could not refresh Bitcoin data',

    serviceHealth: {
      title: 'Service health',
      intro: 'Fabric node status, Fabric node wallet balance, Beacon, and Lightning.',
      beacon: 'Beacon:',
      beaconFederation: 'Beacon Federation',
      epochJson: 'Epoch (JSON)',
      manifestJson: 'Manifest (JSON)',
      bitcoin: 'Bitcoin:',
      hubBalance: 'Fabric node wallet balance:',
      hubBalanceNote: (regtest) => (regtest ? '(regtest block rewards go here)' : '(on-chain)'),
      beaconBalance: 'Beacon balance:',
      beaconEpoch: (n) => `(epoch ${n})`,
      lightning: 'Lightning:',
      lightningNotConfigured: (regtest) => (regtest ? 'Not running yet. It starts automatically on regtest.' : 'Not configured'),
      lightningStub: 'Stub (for UI testing)',
      lightningUnknown: 'Unknown'
    },

    console: {
      intro: 'From this Fabric node’s Bitcoin Core node.',
      chain: 'Chain',
      chainHeight: 'Chain height',
      headers: 'Headers',
      verification: 'Verification progress',
      initialSync: '(initial sync)',
      difficulty: 'Difficulty',
      network: 'Network',
      medianTime: 'Median time',
      pruning: 'Pruning',
      prunedBefore: 'Pruned node: block files below height',
      prunedAfter: 'are deleted. This Fabric node removes those blocks from its local document catalog only. The Beacon still tracks the chain tip, and peers can offer older blocks.',
      mempool: 'Mempool',
      mempoolTxs: 'Transactions',
      memoryUsage: 'Memory usage',
      mempoolSize: 'Total size',
      mempoolFees: 'Total fees (estimate)',
      partialSum: '(partial sum)',
      minRelayFee: 'Minimum relay fee',
      mempoolMinFee: 'Mempool minimum fee',
      feeRate: (satPerVb) => `${satPerVb} sat/vB`,
      networkTitle: 'Network',
      connections: 'Connections',
      connectionsValue: (total, inbound, outbound) => `${total} (${inbound} in, ${outbound} out)`,
      relayFee: 'Relay fee',
      userAgent: 'User agent',
      protocol: 'Protocol version',
      protocolValue: (protocol, version) => `Protocol ${protocol} · version ${version}`,
      playnet: 'Playnet peers',
      playnetLead: 'Bitcoin Core connects to:',
      deployments: 'Consensus deployments',
      deploymentsEmpty: 'No deployment data. This needs a Bitcoin Core version that reports deployment info.',
      deployment: 'Deployment',
      status: 'Status',
      heightBit: 'Height / bit',
      active: 'Active',
      inactive: 'Inactive',
      bit: (n) => ` · bit ${n}`,
      peers: (n) => `Peers (${n})`,
      peersTableFailed: (n) => `Bitcoin Core reports ${plural(n, 'peer connection')}, but the peer list did not load. Select Refresh peer list to try again.`,
      noPeers: 'Bitcoin Core has no peers.',
      noPeersRegtest: 'This is normal on managed regtest until an outbound peer connects. Connect to the playnet peers listed above.',
      noPeersFaucetBefore: 'Once connected, you can get regtest coins from another Fabric node’s faucet, such as',
      noPeersFaucetLink: 'the hub.fabric.pub faucet',
      noPeersFaucetAfter: '. Paste your receive address there, then generate a block here to confirm.',
      noPeersDeveloper: 'Add peers from a terminal with npm run bitcoin:addnode.',
      noPeersMainnet: 'Check the network connection, firewall, and peer settings of this Bitcoin Core node.',
      peersOffline: 'Peers appear once Bitcoin Core is reachable.',
      refreshPeers: 'Refresh peer list',
      address: 'Address',
      direction: 'Direction',
      ping: 'Ping (ms)',
      traffic: 'Data in / out',
      height: 'Height',
      inbound: 'Inbound',
      outbound: 'Outbound'
    },

    tools: {
      title: 'Search and tools',
      txidLabel: 'Transaction ID',
      txidPlaceholder: '64 hexadecimal characters',
      openTransaction: 'Open transaction',
      txidInvalid: 'Enter a transaction ID: 64 hexadecimal characters.',
      broadcastTitle: 'Broadcast a raw transaction',
      broadcastIntro: 'Sends a signed transaction to the network through this Fabric node. Needs the admin token.',
      broadcastLabel: 'Raw transaction (hex)',
      broadcastPlaceholder: 'Paste the signed transaction hex',
      broadcast: 'Broadcast transaction',
      broadcastFailed: 'Could not broadcast the transaction',
      broadcastOk: 'Transaction broadcast',
      txidLead: 'Transaction ID:'
    },

    wallet: {
      title: 'Wallet',
      yoursLead: 'Your wallet:',
      yours: 'identity fingerprint, receive address, and balance (the same balance as the top bar).',
      hubLead: 'Fabric node wallet:',
      hub: (regtest) => `this Fabric node’s Bitcoin Core wallet, used for ${regtest ? 'regtest mining rewards' : 'on-chain funds'}, optional admin sends, and Payjoin.`,
      documentsLead: 'Documents:',
      documentsBefore: 'publishing is free. Paid',
      distribute: 'distribution',
      documentsAfter: 'uses on-chain invoices tied to your identity.',
      hubRuns: (payjoin, lightning) => {
        if (payjoin && lightning) return 'This Fabric node runs one Payjoin receiver and one Lightning service.';
        if (payjoin) return 'This Fabric node runs one Payjoin receiver.';
        return 'This Fabric node runs one Lightning service.';
      },
      turnOnFeatures: `Turn on Bitcoin — Payments or Lightning under ${FEATURE_VISIBILITY} to use Payjoin deposits and Lightning on this page.`,
      watchOnly: 'Watch-only: the Fabric node never holds your keys. Your balance is read from your public key.',
      walletId: 'Wallet ID:',
      fingerprint: 'Identity fingerprint:',
      keysOnHub: 'Keys on the Fabric node:',
      keysYes: 'Yes (can sign)',
      keysNo: 'No. Your keys never leave your device.',
      balance: 'Your balance:',
      confirmed: 'Confirmed:',
      unconfirmed: 'Unconfirmed:',
      regtestZero: 'Just received coins? Generate a block to confirm them. Your balance counts confirmed coins only. If the faucet sent to an address other than your receive address, the coins went elsewhere and will not show here.',
      receiveAddress: 'Receive address:',
      nextAddress: 'Next address',
      nextAddressTitle: 'Use the next receive address',
      nextAddressFailed: 'Could not derive the next receive address. Check that your identity is loaded, then try again.',
      receiveIndex: 'Receive address index:',
      payjoinToggle: 'Use Payjoin for operator deposit sessions',
      payjoinStatus: 'Payjoin service:',
      payjoinAvailable: 'Available'
    },

    lookup: {
      addressRequired: 'Enter an address.',
      title: 'Look up an address balance',
      intro: 'Check the balance of any on-chain address. The Fabric node holds no keys for this. It scans unspent outputs, so it works on pruned nodes without a transaction index.',
      label: (network) => (network ? `Address (${network})` : 'Address'),
      useMine: 'Use my address',
      useMineTitle: 'Use your current receive address',
      submit: 'Look up balance',
      failed: 'Could not look up the balance',
      ok: 'Address balance',
      balance: 'Balance:',
      network: 'Network:',
      noData: 'The Fabric node returned no balance for this address.'
    },

    addressPlaceholder: {
      regtest: 'bcrt1… or m/44\'/0\'/0\'/0/0',
      test: 'tb1… or 2N…',
      main: 'bc1… or 3…',
      other: 'Address on this network'
    },

    crowdfunds: {
      title: 'Crowdfunds',
      before: 'Taproot campaign vaults, donations, Payjoin to a campaign, payouts, and refunds are on the',
      link: 'Crowdfunds',
      after: 'page.'
    },

    sendMoved: {
      title: 'Send a payment (on-chain)',
      body: 'Sending is on the wallet transactions page, which also has the Federation multisig vault tools.',
      link: 'Open wallet transactions'
    },

    lightning: {
      title: 'Lightning node',
      intro: 'Your Lightning node runs beside Bitcoin Core. Fund it on-chain, share its connection string, and open payment channels to other nodes.',
      running: 'Lightning node running',
      channels: (n) => `${plural(n, 'channel')}.`,
      share: 'Share your node',
      nodeId: 'Node ID:',
      address: 'Address:',
      connect: 'Connection string:',
      copyNode: 'Copy node details',
      copyNodeTitle: 'Copy the node ID, address, and connection string',
      unavailableTitle: 'Lightning is not available',
      unavailable: 'Lightning runs automatically on regtest. Use regtest for local development.',
      fundTitle: 'Fund the Lightning node',
      fundIntro: 'Send on-chain bitcoin to this address to fund the Lightning node. It needs funds before it can open channels. On regtest, use the faucet; otherwise send a payment.',
      depositAddress: 'Deposit address:',
      copyDeposit: 'Copy deposit address',
      useInFaucet: 'Use in faucet',
      useInFaucetTitle: 'Copy this address and open the faucet',
      onChain: 'On-chain balance:',
      confirmed: (amount) => `${amount} confirmed`,
      plusUnconfirmed: (amount) => `+ ${amount} unconfirmed`,
      plusImmature: (amount) => `+ ${amount} immature`,
      total: (amount) => `= ${amount} total`,
      needMin: (min) => `Channels need at least ${sats(min)}.`,
      regtestConfirm: 'On regtest, generate a block after sending to confirm it, then refresh.',
      channelsTitle: (n) => `Channels (${n})`,
      noChannels: 'No channels yet. Create one below to connect to another Lightning node.',
      peer: 'Peer',
      state: 'State',
      capacity: 'Capacity',
      ourBalance: 'Our balance',
      shortChannelId: 'Short channel ID',
      createTitle: 'Create channel',
      createIntro: 'Connect to another node and open a channel. Paste its connection string (id@host:port) from its Share your node section.',
      remote: 'Remote node (id@host:port)',
      channelAmount: (min) => `Channel amount in sats (at least ${min.toLocaleString()})`,
      push: 'Push to peer in millisats (optional)',
      create: 'Create channel',
      remoteRequired: 'Enter the remote node as id@host:port.',
      remoteFormat: 'Enter the remote node as id@host:port, for example 03abc…@192.168.50.5:9735.',
      amountMin: (min) => `Channel amount must be at least ${sats(min)}.`,
      createFailed: 'Could not create the channel',
      created: 'Channel created',
      hintConnect: 'Fill in Remote node with the other node’s connection string from its Share your node section. The other node must be running and reachable. Across machines, use the host’s network address, not 127.0.0.1.',
      hintWrongKey: 'The handshake failed: the node ID does not match the node at that address. Use the other node’s connection string, not your own, and do not connect this Fabric node to itself.',
      hintBadFd: 'Bad file descriptor usually means Core Lightning ran out of resources. Restart the Lightning node, raise the open-file limit (ulimit -n), and check that the remote is listening (nc -zv host 9735).',
      hintFeature44: 'Unsupported feature 44: the remote node does not support channel types (BOLT 9). Upgrade the remote Lightning node (LND, Core Lightning, or Eclair) to a 2021 or later release.',
      statusLead: 'Status:',
      statusPeers: (n) => plural(n, 'peer'),
      statusIdle: (n) => `(${n} idle disconnected)`,
      response: 'Lightning response'
    },

    utxos: {
      show: 'Show unspent outputs',
      hide: 'Hide unspent outputs',
      title: 'Unspent outputs (UTXOs)',
      intro: 'Unspent outputs reported by the payments API.',
      empty: 'The payments API returned no unspent outputs.',
      txid: 'Transaction ID',
      vout: 'Output',
      amount: 'Amount',
      confirmations: 'Confirmations'
    },

    upstream: {
      title: 'Upstream API settings',
      explorer: 'Explorer API URL',
      payments: 'Payments API URL',
      lightning: 'Lightning API URL',
      payjoin: 'Payjoin API URL',
      token: 'API token (optional)',
      tokenPlaceholder: 'Token'
    },

    errors: {
      recipientRequired: 'Enter a recipient address.',
      amountPositive: 'Enter an amount in sats greater than zero.',
      adminSpend: 'Sending from the Fabric node wallet needs the admin token for this Fabric node. Add it under Settings → Admin.'
    },

    notify: {
      blockTitle: 'New block (regtest)',
      blockSubtitle: (count, tip) => (count > 1 ? `${count} blocks · tip ${tip}…` : `Tip ${tip}…`),
      blockFallback: 'Chain tip updated. Open the Bitcoin dashboard for details.'
    }
  },

  blockList: {
    title: 'Explorer',
    recentBlocks: 'Recent blocks',
    loading: 'Loading blocks…',
    mempool: (n) => `Mempool transactions (${n})`
  },

  scroller: {
    title: 'Nearby blocks',
    loading: 'Loading blocks…',
    hint: 'Drag or scroll. Older blocks are on the left.',
    txCount: (n) => `${n} tx`,
    feeRate: (rate) => `~${rate} sat/vB`,
    fees: (amount) => `${amount} sats in fees`,
    full: (percent) => `${percent}% of the block weight limit`,
    blockTitle: (height) => `Block #${height}`,
    currentTitle: (height) => `Block #${height} (this block)`,
    current: 'This block'
  },

  block: {
    title: (label) => `Block ${label}`,
    median: (time) => `(median time ${time})`,
    unixTitle: (seconds) => `Unix time ${seconds}`,
    previous: 'Previous block',
    next: 'Next block',
    noPrevious: 'No previous block (genesis or unknown)',
    noNext: 'No next block yet. This is the chain tip on this Fabric node.',
    missingTitle: 'Missing block hash',
    missingBody: 'Open a block from the explorer. Block links include a 64-character block hash.',
    loading: 'Loading block…',
    invalidHash: 'Invalid block hash. A block hash is 64 hexadecimal characters.',
    loadFailed: 'Could not load the block',
    notFoundTitle: 'Block not found',
    notFoundBody: 'This Fabric node’s Bitcoin Core node does not have this block, or the hash belongs to another network.',
    confirmationsTitle: 'Confirmations on this Fabric node',
    txCountTitle: 'Number of transactions',
    sizeTitle: 'Serialized block size',
    weightTitle: 'Block weight (BIP141)',
    weight: (n) => `Weight ${n}`,
    strippedTitle: 'Size without witness data',
    stripped: (n) => `Stripped ${n} bytes`,
    details: 'Block details',
    hash: 'Hash',
    height: 'Height',
    chainTip: 'None (chain tip)',
    merkleRoot: 'Merkle root',
    version: 'Version',
    bits: 'Bits',
    difficulty: 'Difficulty',
    nonce: 'Nonce',
    chainwork: 'Chainwork',
    hex: '(hex)',
    transactions: 'Transactions',
    noTransactions: 'This block has no transactions in the response.',
    txid: 'Transaction ID',
    value: 'Value'
  },

  transaction: {
    title: 'Transaction',
    missingTitle: 'Missing transaction ID',
    missingBody: 'Open a transaction from the explorer or your wallet. Transaction links include a 64-character transaction ID.',
    required: 'Enter a transaction ID.',
    invalid: 'Invalid transaction ID. A transaction ID is 64 hexadecimal characters.',
    loadFailedFallback: 'Could not load the transaction. Check that Bitcoin is running, then try again.',
    loading: 'Loading transaction…',
    loadFailed: 'Could not load the transaction',
    notFoundTitle: 'Transaction not found',
    notFoundBody: 'This Fabric node’s Bitcoin Core node has no record of this transaction. It may belong to another network, or the node may be pruned or lack a full transaction index.',
    waitingTitle: 'Waiting for confirmation',
    waitingBody: 'This transaction is not in a block yet. While it waits in the mempool it can be replaced or dropped. When it confirms depends on miners and its fee.',
    txid: 'Transaction ID',
    confirmations: 'Confirmations',
    zeroConfirmations: '0 (unconfirmed)',
    block: 'Block',
    notInBlock: 'Not in a block yet',
    size: 'Size',
    inputs: (n) => `Inputs (${n})`,
    previousOutput: 'Previous output',
    outputIndex: 'Output index',
    scriptSig: 'Script (scriptSig)',
    coinbase: 'Coinbase (new coins)',
    outputs: (n) => `Outputs (${n})`,
    total: (amount) => `Total: ${amount}`,
    noOutputs: 'No outputs.',
    index: 'Index',
    value: 'Value',
    addressOrType: 'Address or type',
    scriptPubKey: 'Script (scriptPubKey)',
    nonStandard: 'Non-standard',
    raw: 'Raw transaction'
  },

  transactions: {
    title: 'Transactions',
    yourWallet: 'Your wallet:',
    breakdown: (confirmed, unconfirmed, time) => `Confirmed ${confirmed} · unconfirmed ${unconfirmed} · updated ${time}`,
    sendTitle: 'Send a payment (on-chain)',
    sendIntro: 'The Fabric node wallet sends this payment. It needs the admin token for this Fabric node.',
    recipient: 'Recipient address',
    recipientPlaceholder: 'bcrt1… or m/44\'/0\'/0\'/0/0',
    amount: 'Amount (sats)',
    memo: 'Memo (optional)',
    memoPlaceholder: 'Note for your records',
    send: 'Send payment',
    sendFailed: 'Could not send the payment',
    sent: 'Payment sent',
    activityTitle: 'Your wallet activity',
    activityIntro: 'Only transactions tied to your wallet are listed.',
    activityEmpty: 'No transactions for this wallet yet.',
    txid: 'Transaction ID',
    contract: 'Contract',
    amountHeader: 'Amount',
    confirmations: 'Confirmations',
    time: 'Time',
    sentLabel: 'Sent',
    receivedLabel: 'Received',
    liveTitle: 'Live Fabric node transactions',
    liveIntro: 'Transactions the Fabric node sees in its payments and mempool feed. Refreshes every 10 seconds.',
    liveEmpty: 'No transactions to show right now.',
    fee: 'Fee',
    value: 'Value'
  },

  branchBar: {
    title: 'Your wallet',
    body: (account) => `This wallet belongs to Fabric account ${account}. New addresses are SegWit; older standard addresses of the same account are watched too. Receive addresses you have used are saved in this browser. More in`,
    settingsLink: 'Settings → Bitcoin wallet',
    path: (segwit, standard) => `SegWit account ${segwit} (receive 0/*, change 1/*); standard account ${standard} is watched.`,
    segwitXpub: 'SegWit account public key:',
    noKey: 'Your wallet appears here once your identity is loaded. Switch accounts in the identity dialog.'
  },

  settingsWallet: {
    title: 'Bitcoin wallet',
    intro: 'Each Fabric account has its own wallet, kept apart from your Fabric identity key. Switch accounts or networks in the identity dialog; the wallet follows.',
    pathLead: 'New addresses:',
    pathTail: (account) => `(account ${account}, SegWit). Receive addresses use 0/*; change uses 1/*.`,
    standardLead: 'Also watched:',
    standardTail: 'standard addresses of the same account, for coins received there before.',
    walletsTitle: 'Your wallet and the Fabric node wallet',
    walletsYours: 'This page covers your wallet: keys in your browser that receive, send, and show the balance in the top bar.',
    walletsHub: 'The Fabric node wallet belongs to this Fabric node’s Bitcoin Core node (regtest rewards, optional admin sends, and Payjoin receiving) and uses different keys.',
    walletsMainnet: 'On mainnet, treat Fabric node admin access as privileged, and never send your funds to the Fabric node wallet address by mistake.',
    backupLead: 'Backup and recovery:',
    backup: 'keep your recovery phrase (and its passphrase, if you set one) safe. Fabric node never stores it; your encrypted backup holds the sealed key only.',
    securityLink: 'Security',
    securityAfter: 'covers your Passport sign-in and linked devices.',
    walletIdLead: 'Wallet ID',
    walletIdNote: '(the ID the Fabric node uses for this account’s balance):',
    segwitXpub: (account) => `SegWit account public key (account ${account}):`,
    standardXpub: (account) => `Standard account public key (account ${account}):`,
    lockedNote: 'Unlock your identity with your password to sign. While it is locked, the balance still shows.',
    watchOnlyNote: 'Passport sign-ins share a wallet only when you allow it. Sign in again and tick the wallet box to see it here.',
    noXpubSuffix: 'Then this page shows your account public keys and wallet ID.',
    documentsLead: 'Documents and on-chain payments:',
    documentsBefore: 'publishing is free. Distribution and paid downloads use invoices you pay from the',
    bitcoinLink: 'Bitcoin',
    documentsMiddle: 'page. Check on-chain activity in',
    resourcesLink: 'Bitcoin resources',
    documentsAfter: 'or the explorer.',
    relatedLabel: 'Related pages',
    allSettings: 'All settings',
    documents: 'Documents',
    invoices: 'Invoices',
    payments: 'Payments'
  },

  node: {
    title: 'Bitcoin node',
    intro: 'The Bitcoin Core node this Fabric node runs: chain state, mempool, network, soft-fork deployments, peers, and tools to look up or broadcast transactions.'
  },

  lightning: {
    title: 'Lightning',
    statusLabels: {
      RUNNING: 'Running',
      OK: 'Running',
      STUB: 'Stub (for UI testing)',
      NOT_CONFIGURED: 'Not configured',
      UNAVAILABLE: 'Unavailable',
      ERROR: 'Error'
    },
    channels: 'Channels',
    noChannels: 'No channels yet.',
    peer: 'Peer',
    state: 'State',
    capacity: 'Capacity',
    invoicesTitle: 'Invoices and payments',
    invoiceAmount: 'Invoice amount (sats)',
    invoiceAmountPositive: 'Enter an invoice amount in sats greater than zero.',
    invoiceMemo: 'Invoice memo (optional)',
    invoiceMemoPlaceholder: 'Shown to the payer',
    createInvoice: 'Create invoice',
    invoiceInput: 'Invoice (BOLT11)',
    decode: 'Decode invoice',
    pay: 'Pay invoice',
    failed: 'Lightning request failed',
    response: 'Lightning response'
  },

  channel: {
    title: 'Lightning channel',
    stateTitle: 'Channel state',
    missingTitle: 'Missing channel ID',
    missingBody: 'Open a channel from the Lightning page. Channel links include the channel ID.',
    loading: 'Loading channel…',
    notFoundTitle: 'Channel not found',
    notFoundBody: 'This Fabric node’s Lightning node has no channel with this ID. It may have closed. If you came from a transaction, try the funding transaction ID.',
    loadFailed: 'Could not load channels',
    loadFailedFallback: 'Could not load the channel. Check that Lightning is running, then try again.',
    channelId: 'Channel ID',
    peer: 'Peer',
    shortChannelId: 'Short channel ID',
    state: 'State',
    capacity: 'Capacity',
    ourBalance: 'Our balance',
    funding: 'Funding transaction',
    closeTitle: 'Close channel',
    closeIntro: 'Closing cooperatively returns the funds to the Lightning node’s on-chain wallet once the closing transaction confirms.',
    close: 'Close channel',
    closeRefused: 'The Lightning node did not close the channel.',
    closeFailed: 'Could not close the channel. Check that Lightning is running, then try again.'
  }
};
