'use strict';

const { plural, sats } = require('./common');

const explorerOff = 'Turn on Bitcoin block and transaction pages under Settings → Admin → Feature visibility to open this transaction.';
const range = (from, to, total) => `Showing ${from}–${to} of ${total}`;

module.exports = {
  explorerOff,
  range,
  dotSource: 'Graph source (DOT)',

  peerList: {
    home: 'Home',
    title: 'Peers',
    summary: 'Other Fabric nodes and browsers this Fabric node talks to. Every peer is known by the key it signs its messages with.',
    stats: {
      label: 'Network summary',
      status: 'This Fabric node',
      peers: 'Peers online',
      peersValue: (online, total) => `${online} of ${total}`,
      mesh: 'Browser mesh',
      meshReady: 'Ready for browsers',
      meshNotReady: 'Starting'
    },
    about: {
      heading: 'About peers'
    },
    intro: 'Peers are other Fabric nodes this Fabric node talks to. Each one has a Fabric Peer ID: the public key it signs every message with, so you can tell who a message really came from. Browsers can also join through this Fabric node and connect to each other directly.',
    introDeveloper: 'The Fabric Peer ID is a compressed secp256k1 public key, often shown in bech32m form (id1…). Signed P2P Message frames bind to that key; TCP sessions and inventory relay use the same ID once it is confirmed on the wire (Verified ID). Browser rows show the Fabric node signaling ID until the peer proves its key (ID not yet verified). The Address column uses identity@host:port: the TCP listen address, or the WebRTC signaling host.',
    loading: 'Connecting to the Fabric node and loading network status…',
    selfLabel: 'This Fabric node',

    self: {
      heading: 'This Fabric node',
      online: 'Online',
      paused: 'Paused',
      offline: 'Offline',
      state: 'Network state:',
      stateUnknown: 'unknown',
      pausedHint: 'The Fabric node is reachable, but peer-to-peer networking is paused until it starts.',
      peerId: 'Fabric Peer ID',
      peerIdTitle: 'The public key this Fabric node signs its messages with.',
      legacyId: 'Node ID (older format)',
      legacyIdTitle: 'This ID can change. Update the Fabric node to get a stable Fabric Peer ID.',
      legacyIdNote: 'This Fabric node runs an older version, so this ID can change. Update the Fabric node before you share it.',
      listen: 'Listening on',
      copyAddress: 'Copy connection address',
      copyAddressTitle: 'Copy this Fabric node’s address (public key@host:port) so another Fabric node can connect to it.',
      copied: 'Connection address copied.'
    },

    chain: {
      heading: 'Bitcoin chain',
      height: 'Block height',
      tip: 'Latest block',
      tipExplorerOff: (hash) => `${hash}. Turn on Bitcoin explorer pages under Settings → Admin → Feature visibility to open it.`,
      network: 'Network:',
      mempool: 'Mempool:',
      mempoolCount: (n) => plural(n, 'transaction'),
      inView: 'Peers in view:',
      inViewCount: (n) => `${n} (direct and browser)`,
      relayHeading: 'Block relay',
      relayBody: 'When this Fabric node sees a new Bitcoin block, it signs a short notice and sends it to its peers, who pass it on. Compare the block height and latest block with your peers to check that you are on the same chain.',
      relayDeveloper: 'On a new tip (ZMQ hashblock) this Fabric node signs BitcoinBlock P2P messages; peers relay the same wire bytes and drop duplicates. Compare height and tip after addnode or long regtest chains.'
    },

    primary: {
      heading: 'Primary Fabric node',
      body: 'Pick a long-running Fabric node you trust as your primary peer. It relays new Bitcoin blocks and helps rate other peers. The public Fabric node at hub.fabric.pub is the default.',
      payjoin: 'Payjoin: this Fabric node supports BIP 78 deposit sessions. The full Payjoin v2 (BIP 77) directory flow is planned.',
      payjoinLink: 'How Payjoin v2 works',
      payjoinDeveloper: 'Deposit sessions use an absolute pj= URL where enabled. Experimental node-local BIP 77 mailboxes are listed under the fabricProtocol capability. The v2 directory with HPKE and OHTTP is not integrated yet.',
      coinsHeading: 'Regtest coins from another Fabric node',
      coinsBefore: 'Peers do not move Bitcoin. On playnet, if your own',
      coinsFaucet: 'faucet',
      coinsMiddle: 'is empty, connect your Bitcoin node to the others (see',
      coinsBitcoin: 'Bitcoin',
      coinsAfterBitcoin: '→ Network), then ask a Fabric node that still has funds, such as',
      coinsAfter: 'Use the same receive address shown on your Faucet page.',
      addPrimary: (address) => `Add primary Fabric node (${address})`,
      addPrimaryTitle: 'Save as your primary peer and connect to it',
      addRelay: (address) => `Add relay (${address})`,
      addRelayTitle: 'Connect to the relay',
      saved: 'Saved primary:',
      savedNote: 'It is starred in the peer list.'
    },

    mesh: {
      heading: 'Browser peers (WebRTC)',
      registered: (n) => `${n} registered`,
      onHub: (n) => `${n} on this Fabric node`,
      onHubTitle: 'Browsers registered with this Fabric node. Some may also be linked to this browser.',
      local: (n) => `${n} linked to this browser`,
      yourId: 'Your browser ID:',
      starting: 'Starting…',
      connected: 'Connected:',
      connectedCount: (connected, max) => `${connected} of ${max}`,
      connecting: (n) => `, ${n} connecting`,
      ready: 'Ready:',
      intro: 'Browsers connect to each other directly and use this Fabric node to find one another. Once a browser proves its Fabric Peer ID, it shows in the peer list under that ID.',
      republish: 'Republish offer',
      republishTitle: 'Announce this browser to the Fabric node again',
      discover: 'Discover peers',
      discoverTitle: (n) => `Look for browsers to fill ${plural(n, 'free slot')}`,
      slotsFree: (n) => `${plural(n, 'slot')} free`,
      connectById: 'Connect by browser ID…',
      connectByIdTitle: 'Connect to a browser using the ID it registered with this Fabric node',
      ping: 'Ping browsers',
      pingTitle: 'Send a test ping to every connected browser',
      disconnectAll: 'Disconnect all',
      disconnectAllTitle: 'Disconnect every browser linked to this one',
      note: 'Browser peers appear in the list below with a Browser tag and a trust score. A browser that sends oversized or invalid messages is disconnected automatically.'
    },

    topology: {
      heading: 'Peer topology',
      description: 'Solid lines are peers this Fabric node is connected to. Dotted lines are peers that other peers reported in about the last 20 minutes. To reach one of those directly, add it as a peer. To ask it for documents, open a connected peer and use Request documents.'
    },

    table: {
      heading: 'Fabric peers',
      inView: (n) => `${n} in view`,
      counts: (direct, browser) => `${plural(direct, 'direct peer')} · ${plural(browser, 'browser peer')}`,
      localOnly: (n) => ` · ${n} linked only to this browser`,
      refreshTitle: 'Refresh the peer list',
      add: 'Add peer',
      empty: {
        heading: 'No peers yet',
        body: (primary, relay) => `When it starts, the Fabric node connects to its default peers, ${primary} and ${relay}. Add a peer to connect to another Fabric node (port 7777). Browsers that join through this Fabric node also appear here.`
      },
      toolbarLabel: 'Filter peers',
      filtersLabel: 'Show',
      filters: {
        all: 'All',
        online: 'Online',
        direct: 'Direct',
        browser: 'Browser'
      },
      searchLabel: 'Search peers',
      searchPlaceholder: 'Search by ID, address, or name',
      noMatch: 'No peers match.',
      clearFilters: 'Show all peers',
      columns: {
        id: 'Fabric Peer ID',
        address: 'Address',
        status: 'Status',
        bytes: 'Received / sent',
        window: 'Last 10 min / limit',
        windowTitle: 'Data used in the last 10 minutes compared with this peer’s fair share: 1 MiB every 10 minutes, the size of a Bitcoin block, split across 32 peers.',
        seen: 'Last seen',
        actions: 'Actions'
      },
      tags: {
        browser: 'Browser',
        primary: 'Primary',
        verified: 'Verified ID',
        unverified: 'ID not yet verified',
        documents: (n) => plural(n, 'document'),
        trust: (n) => `Trust ${n}`,
        warnings: (n) => plural(n, 'warning')
      },
      icons: {
        browser: 'Browser peer (WebRTC)',
        primary: 'Primary peer',
        verified: 'Fabric Peer ID verified',
        documents: (n) => `Offers ${plural(n, 'document')}`
      },
      status: {
        online: 'Online',
        offline: 'Offline',
        connecting: 'Connecting'
      },
      nicknameTitle: (alias, nickname) => `${alias} (your nickname: ${nickname})`,
      windowCellTitle: (budget) => `Last 10 minutes compared with a ${budget} fair share`,
      windowCellTitleDefault: 'Fair share: 1 MiB every 10 minutes, split across 32 peers',
      disconnectBrowser: 'Disconnect browser peer',
      resync: 'Resync with this peer',
      note: 'Received and sent count the data on each direct connection. The 10-minute limit is a fair share of Bitcoin block bandwidth: 1 MiB every 10 minutes, split across 32 peers (about 32 KiB each). Select a column heading to sort.'
    },

    addModal: {
      title: 'Add peer',
      intro: 'Enter the address of a Fabric node. The default port is 7777. You can paste a full URL.',
      label: 'Peer address',
      placeholder: 'host:port, for example hub.fabric.pub:7777',
      invalid: 'Enter a host or host:port, for example hub.fabric.pub or 127.0.0.1:7777.',
      submit: 'Add peer'
    },

    connectModal: {
      title: 'Connect to a browser',
      intro: 'Enter the ID the other browser registered with this Fabric node. It starts with fabric-bridge-. After it connects, its messages are listed under its Fabric Peer ID once it proves it.',
      label: 'Browser ID',
      submit: 'Connect'
    },

    footer: {
      heading: 'How peers are verified:',
      body: 'Every Fabric message is signed with the sender’s key and carries a hash of its contents, so changes on the way are detected. A peer’s connection and documents are shown under its Fabric Peer ID once the Fabric node confirms it.',
      developer: 'Messages are secp256k1-signed envelopes; the header hash is the double SHA-256 of the body. See fabric/docs/MESSAGE_SECURITY.md in the Fabric repository.'
    }
  },

  peerView: {
    back: 'All peers',
    fallbackTitle: 'Peer',
    status: {
      label: 'Status',
      publicKey: 'Public key, not a peer',
      publicKeyTitle: 'An extended public key (BIP32), not a network connection',
      browser: 'Browser peer',
      browserTitle: 'Registered with this Fabric node for browser connections. No direct connection details yet.',
      resolving: 'Looking up this peer…',
      resolvingTitle: 'Waiting for the Fabric node to send details for this peer',
      connected: 'Connected',
      disconnected: 'Not connected'
    },
    browserTag: 'Browser',
    publicKeyPrefix: 'Public key',
    actions: {
      refresh: 'Refresh peer details',
      reconnect: (address) => `Reconnect to ${address}`,
      disconnect: 'Disconnect this peer',
      resync: 'Resync chain with this peer',
      nickname: 'Set nickname',
      addContact: 'Add to contacts'
    },
    advanced: {
      title: 'Documents, payments, and invites (advanced)',
      relayLabel: 'Relay to seller (optional)',
      relayPlaceholder: 'Seller’s Fabric Peer ID',
      relayTitle: 'If this peer only relays for someone else, enter the seller’s Fabric Peer ID so the request is passed on.',
      requestDocuments: 'Request documents',
      requestDocumentsTitle: 'Ask this peer which documents it offers',
      contractLabel: 'Execution contract ID (optional)',
      contractTitle: 'Include an execution contract from the Contracts page in the invite.',
      invite: 'Invite',
      inviteTitle: 'Invite this peer to a federation or execution contract (admin)'
    },
    invite: {
      failed: 'Could not send the invite. Check the contract ID, then try again.',
      sent: (shortId) => `Invite sent (${shortId}…).`,
      sentPlain: 'Invite sent.',
      modalTitle: 'Invite peer to a contract',
      noteLabel: 'Message to the peer (optional)',
      send: 'Send invite'
    },
    contact: {
      noToken: 'Add the Fabric node admin token under Settings → Admin to save contacts.',
      noPeerId: 'This peer has not shared a Fabric Peer ID yet.',
      notReady: 'Still connecting to the Fabric node. Try again in a moment.',
      failed: 'Could not add this contact. Try again.',
      added: 'Added to your Collaboration contacts.',
      open: 'Open Collaboration'
    },
    rpc: {
      unreadable: 'The Fabric node sent an unreadable reply. Check that it is running, then try again.',
      http: (status) => `The Fabric node returned an error (HTTP ${status}). Try again.`
    },
    tabs: {
      overview: 'Overview',
      chat: (n) => (n > 0 ? `Chat (${n})` : 'Chat'),
      documents: (n) => (n > 0 ? `Documents (${n})` : 'Documents')
    },
    details: {
      connection: 'Connection address',
      copy: 'Copy address',
      copyTitle: 'Copy the public key@host:port address so a Fabric node can connect',
      signalingNote: 'Browsers reach this peer through this Fabric node. Fabric nodes connect directly when the peer shares a direct address.',
      directNote: 'Fabric nodes can connect with this address.',
      peerId: 'Peer ID',
      publicKey: 'Public key',
      address: 'Address',
      nickname: 'Nickname (only on this Fabric node)',
      alias: 'Name it shares',
      trust: 'Trust score',
      data: 'Data',
      dataTotals: (received, sent) => `${received} received, ${sent} sent`,
      dataWindow: (used, budget) => `Last 10 min: ${used} of ${budget} fair share`,
      firstSeen: 'First seen',
      lastSeen: 'Last seen',
      socket: 'Connection',
      socketConnected: 'Connected',
      lastMessage: (when) => `last message ${when}`,
      failures: (n) => plural(n, 'failed attempt')
    },
    neighbors: {
      heading: 'Peers it knows about',
      description: 'Other Fabric nodes this peer reported. To ask one of them for documents through this peer, select Use as relay, then Request documents in the advanced panel.',
      openTitle: 'Open peer details',
      useAsRelay: 'Use as relay',
      useAsRelayTitle: 'Send document requests for this peer through the one you are viewing'
    },
    publicKeyRoute: {
      heading: 'This is a public key, not a peer',
      bodyBefore: 'This link uses an extended public key (xpub or tpub), often the sender shown on an activity. Chat and documents need a connected Fabric node. Open',
      peersLink: 'Peers',
      bodyAfter: 'to find one.'
    },
    waiting: {
      heading: 'No details yet',
      bodyBefore: 'The Fabric node has not sent anything about this peer yet. Select Refresh, or open',
      peersLink: 'Peers',
      bodyAfter: 'and add its address. Details appear here when the Fabric node answers.',
      slowHeading: 'Still waiting',
      slowBody: 'Check that this browser is connected to the Fabric node. Add the peer from the Peers page, then open this link again.'
    },
    chat: {
      heading: 'Chat',
      lockedHeading: 'Identity locked',
      watchOnlyHeading: 'Watch-only identity',
      noIdentityHeading: 'No identity',
      received: 'Messages you receive still appear here.',
      offline: 'This peer is offline. Messages are queued and sent when it reconnects.',
      sending: 'sending…',
      queuedTitle: 'This message will be sent when the peer is online.',
      unknownSender: 'unknown',
      empty: 'No messages with this peer yet.',
      placeholder: 'Type a message…',
      placeholderLocked: 'Unlock your identity to send messages',
      placeholderWatchOnly: 'Import your full key to send messages',
      placeholderNoIdentity: 'Log in to send messages',
      sendTitle: (destination) => `Send to ${destination} through the Fabric node`
    },
    documents: {
      heading: 'Documents this peer offers',
      introBefore: 'Documents published by this peer',
      introAfter: 'Author shows where a document came from, when known. While the peer is connected, open the advanced panel and select Request documents to get its latest list.',
      lastRequest: (when) => `Last request: ${when}`,
      viaHttp: 'sent over HTTP',
      viaWebSocket: 'sent over WebSocket',
      accepted: 'The Fabric node passed the request to the peer.',
      received: (n) => `${plural(n, 'document')} received.`,
      none: 'Nothing received yet. Wait for a reply, or check the relay target.',
      rawToggle: 'Show raw document list (JSON)',
      fallbackName: 'Document',
      id: 'ID:',
      author: 'author',
      size: (n) => `${(Number(n) || 0).toLocaleString()} bytes`,
      published: 'published',
      empty: 'This peer has not shared a document list yet. While it is connected, use Request documents in the advanced panel.'
    },
    exchange: {
      tag: 'Sold by document exchange',
      buy: 'Buy',
      buyTitle: 'Ask this Fabric node’s market agent to buy it: it opens an exchange with the seller, pays the HTLC from the Fabric node wallet within its budget, and stores the document once it opens.',
      operatorOnly: 'The Fabric node operator can buy it.',
      wanted: 'Added to the market agent’s wants. It buys within its budget and stores the document when it opens; follow it under Market.',
      freeTag: 'Free by document exchange',
      get: 'Get',
      getTitle: 'Fetch it free from this peer through a document exchange: every chunk is checked against the signed terms, nothing is paid, and the document is stored once it opens.',
      getOperatorOnly: 'The Fabric node operator can fetch it.',
      gotWanted: 'Fetching from this peer for free. The document is stored when it opens; follow it under Market.'
    },
    nicknameModal: {
      title: 'Set nickname',
      label: 'Nickname (only on this Fabric node)',
      save: 'Save nickname'
    }
  },

  contractsHome: {
    home: 'Home',
    title: 'Contracts',
    refreshTitle: 'Reload all contract lists',
    intro: 'Contracts are agreements this Fabric node keeps track of: application contracts that other nodes publish, paid storage for documents, programs anyone can run and check, Taproot crowdfunds, and payment channels. When Bitcoin is running, the payments behind them are checked on-chain.',
    sectionsLabel: 'Contract sections',
    sections: {
      overview: 'Overview',
      inspect: 'Inspect',
      application: 'Application',
      storage: 'Storage',
      execution: 'Execution',
      crowdfunds: 'Crowdfunds',
      payments: 'Payments',
      beacon: 'Beacon Federation'
    },
    overview: {
      heading: 'Overview',
      open: 'Open',
      inspect: 'Inspect',
      recent: 'Recent contracts',
      recentEmpty: 'No contracts on this Fabric node yet.',
      cards: {
        application: (n) => n == null ? 'Namespaces other nodes publish here, waiting for the operator or tracked by the Beacon.' : `${n} tracked or pending. Published by other nodes, accepted by the operator.`,
        storage: (n) => `${n} paid storage ${n === 1 ? 'contract' : 'contracts'} for documents.`,
        execution: (n) => `${n} ${n === 1 ? 'program' : 'programs'} anyone can run and check.`,
        crowdfunds: (n) => `${n} Taproot ${n === 1 ? 'campaign' : 'campaigns'}.`,
        payments: (n) => `${n} payment ${n === 1 ? 'channel' : 'channels'}: Lightning and Fabric, with their liquidity.`,
        inspect: 'Follow any contract step by step and debug its message chain.'
      }
    },
    inspector: {
      heading: 'Inspect a contract',
      intro: 'Pick a contract to see where it is in its lifecycle, take the next step when this Fabric node can, read its journal, and trace the Fabric messages behind it.',
      pickerPlaceholder: 'Choose a contract or paste its ID',
      pickerAddition: 'Inspect',
      pickerEmpty: 'No contracts match. Paste a full contract ID.',
      choose: 'Choose a contract above to inspect it.',
      unnamed: 'Unnamed',
      notFound: 'This Fabric node has no contract with that ID, or you may not see it.',
      loadFailed: 'Could not load the contract.',
      noRecord: 'This Fabric node keeps no record for this ID, but messages name it. See the message chain.',
      journalHelp: 'Fabric node log messages that name this contract, newest first.',
      complete: 'All steps done',
      progress: (done, total) => `${done} of ${total} steps done`,
      tabsLabel: 'Inspector views',
      tabs: {
        steps: 'Steps',
        journal: 'Journal',
        chain: 'Message chain',
        codec: 'Decode'
      },
      kinds: {
        application: 'Application',
        storage: 'Storage',
        execution: 'Execution',
        document: 'Editable document',
        unknown: 'Contract'
      },
      steps: {
        application: {
          published: { title: 'Published', description: 'Another node sent a signed CONTRACT_PUBLISH naming this namespace.' },
          accepted: { title: 'Accepted', description: 'The operator accepts it, so the Beacon tracks its state root.' },
          sidechain: { title: 'Sidechain provisioned', description: 'The Fabric node keeps a sidechain document for the namespace, sealed under /namespaces/<id>.' },
          sealed: { title: 'State sealed', description: 'At least one state patch was sealed into the Fabric node statechain.' },
          messages: { title: 'Messages flowing', description: 'Contract messages were logged or queued for the namespace.' }
        },
        storage: {
          document: { title: 'Document chosen', description: 'The document to keep copies of.' },
          paid: { title: 'Paid', description: 'A Bitcoin payment for the hosting invoice.' },
          recorded: { title: 'Recorded', description: 'The Fabric node checked the payment and recorded the contract.' },
          replicated: { title: 'Replicated', description: 'Every requested copy is stored.' }
        },
        execution: {
          program: { title: 'Program written', description: 'A JSON program with at least one step.' },
          registered: { title: 'Registered', description: 'Stored in the Fabric node registry (paid on-chain when Bitcoin is running).' },
          run: { title: 'Run', description: 'The Fabric node ran it and produced a run fingerprint anyone can recompute.' },
          anchored: { title: 'Anchored', description: 'The run fingerprint was written to Bitcoin (regtest, admin). Open the contract to anchor.' }
        },
        document: {
          published: { title: 'Made editable', description: 'A DocumentContract names its editors.' },
          revised: { title: 'Revised', description: 'Editors signed later versions.' },
          head: { title: 'Current version', description: 'The newest version that is not a fork.' }
        },
        unknown: {
          recorded: { title: 'Recorded', description: 'This Fabric node holds a record for the contract.' }
        }
      },
      actions: {
        accept: 'Accept',
        accepted: 'Accepted. The Beacon will include it in the next checkpoint.',
        acceptFailed: 'Could not accept the contract.',
        run: 'Run on Fabric node',
        ran: 'Ran on the Fabric node.',
        runFailed: 'The Fabric node could not run the program.',
        runCommitment: 'Run fingerprint',
        goTo: 'Go there',
        open: 'Open contract'
      },
      chain: {
        loadFailed: 'Could not load messages for this contract.',
        recordFailed: 'Could not load that message.',
        count: (n) => `${n} ${n === 1 ? 'message' : 'messages'}`,
        threads: (n) => `${n} ${n === 1 ? 'thread' : 'threads'}`,
        depth: (n) => `depth ${n}`,
        missing: (n) => `${n} missing ${n === 1 ? 'parent' : 'parents'}`,
        missingTitle: 'Messages whose parent frame this Fabric node never logged for the contract',
        missingRow: 'parent missing',
        missingRowTitle: (parent) => `Parent ${parent} is not in this contract’s log`,
        childrenTitle: 'Replies to this message',
        allTypes: 'All types',
        typeFilter: 'Filter by message type',
        openLog: 'Message log',
        openLogTitle: 'Open the full message log filtered to this contract',
        none: 'No messages name this contract.',
        columns: {
          message: 'Message',
          frame: 'Frame',
          author: 'Author',
          when: 'When'
        },
        recordTitle: 'Message',
        openRecord: 'Open record',
        ancestors: 'Chain',
        thisMessage: 'this message',
        children: 'Replies'
      },
      codec: {
        help: 'Paste an opaque fabric: message to check its body hash and signature, or a frame / log ID to open its record.',
        label: 'fabric: message or message ID',
        placeholder: 'fabric:…',
        decode: 'Decode',
        empty: 'Paste a fabric: message or a message ID.',
        failed: 'Could not decode that message.',
        type: 'Type',
        bytes: 'Bytes',
        signedBy: (author) => `Signed by ${author}`,
        unsigned: 'Not signed'
      }
    },
    summary: {
      application: 'Application: see below',
      storage: (n) => `Storage: ${n}`,
      execution: (n) => `Execution: ${n}`,
      crowdfunds: (n) => `Crowdfunds: ${n}`,
      channels: (n) => `Channels: ${n}`,
      pending: '…'
    },
    loading: {
      heading: 'Loading contracts…',
      body: (lightning) => `Fetching storage contracts, programs, and crowdfunds${lightning ? ', and payment channels' : ''}. Each section fills in as its list arrives.`
    },
    error: {
      heading: 'Could not load contracts',
      fallback: 'Could not load contracts. Check that the Fabric node is running, then try again.',
      unreadable: 'The Fabric node sent an unreadable contract list. Try again.'
    },
    application: {
      heading: 'Application contracts',
      infoHeading: 'Namespaces tracked by the Beacon',
      bodyBefore: 'Other nodes can publish application contracts to this Fabric node. They wait here until an operator accepts them. Accepted contracts are included in the next Beacon checkpoint and can get their own sidechain. Manage co-signing and the federation vault on',
      beaconLink: 'Beacon Federation',
      developer: 'Inbound CONTRACT_PUBLISH offers become pending application contracts. Accepting one adds it to the Beacon contracts.stateDigest for the next epoch and can provision a contract-namespace sidechain.'
    },
    crowdfunds: {
      heading: 'Crowdfunds',
      infoHeading: 'Campaigns on this Fabric node',
      bodyBefore: 'Crowdfunds collect Bitcoin into a Taproot vault on this Fabric node. They are listed here next to the other contracts. To manage a campaign, including pledges, Payjoin, payout, and refunds, open',
      link: 'Crowdfunds',
      linkOff: 'Crowdfunds (turn on Bitcoin — Crowdfund under Settings → Admin → Feature visibility)',
      fallbackTitle: 'Campaign',
      tag: 'Crowdfund',
      idTitle: 'Campaign ID',
      vault: 'Vault',
      vaultPending: 'Vault address pending',
      goal: (amount) => `· goal ${sats(amount)}`,
      empty: 'No crowdfunds on this Fabric node yet.',
      emptyOpen: 'Open',
      emptyOpenAfter: 'to create one.',
      emptyOff: 'Turn on Bitcoin — Crowdfund under Settings → Admin → Feature visibility to add one.'
    },
    storage: {
      heading: 'Storage contracts',
      infoHeading: 'Paid document storage',
      body: 'A storage contract is created after someone pays to keep copies of a document on the network. The payment is checked on Bitcoin before the contract is recorded.',
      flowLabel: 'Steps:',
      flowSteps: 'request a hosting invoice, pay it on Bitcoin, then the Fabric node records the storage contract.',
      flowRpc: 'Fabric node methods:',
      flowPay: 'pay',
      developer: 'Execution contracts use an L1 registry fee when Bitcoin is enabled; after publishing you can run them on the Fabric node and, on regtest, anchor the run commitment (OP_RETURN) with the admin token from the contract page.',
      filterLabel: 'Show:',
      filters: {
        all: 'All',
        new: 'New',
        newTitle: 'First copy stored',
        partial: 'Partly stored',
        partialTitle: 'Some copies stored, not all',
        complete: 'Fully stored',
        completeTitle: 'All requested copies stored'
      },
      tag: 'Storage',
      copies: (accepted, desired) => `${accepted} of ${desired} copies`,
      document: (id) => `Document ${id}`,
      documentFallback: 'Document storage contract',
      transaction: 'Transaction',
      emptyAll: 'No contracts on this Fabric node yet.',
      empty: {
        all: 'No storage contracts yet.',
        new: 'No new storage contracts.',
        partial: 'No partly stored contracts.',
        complete: 'No fully stored contracts.'
      }
    },
    execution: {
      heading: 'Execution contracts',
      description: 'An execution contract is a small program stored on this Fabric node. Anyone can run it here or in their own browser and compare the results. When Bitcoin is running, publishing costs a small on-chain fee. Without Bitcoin, for local development, publishing is free.',
      descriptionDeveloper: 'With Bitcoin available, publishing calls CreateExecutionRegistryInvoice for an address, then CreateExecutionContract with the funding txid, over POST /services/rpc (the same surface as Run on Fabric node on the contract page).',
      checksHeading: 'How runs are checked',
      checksBody: 'Each run produces a fingerprint of every step. If your browser gets the same fingerprint as the Fabric node, the run is the same. On regtest you can record that fingerprint in a Bitcoin transaction. The Beacon ties the Fabric node’s state to Bitcoin blocks; the federation panel below shows its policy and live data.',
      checksDeveloper: 'The registry ties a programDigest to an on-chain payment. Runs produce a runCommitmentHex that anyone can recompute; regtest can anchor it with OP_RETURN. Beacon epochs record Bitcoin block hash and height, and sidechain state advances by patches and follows L1 reorgs.',
      checkingHeading: 'Checking Bitcoin…',
      checkingBody: 'Finding out whether publishing needs an on-chain payment.',
      paidHeading: 'Publishing needs a Bitcoin payment',
      paidBefore: 'Select Request registry invoice, pay it (for example from',
      paymentsLink: 'Payments',
      paymentsOff: 'Payments, after turning on Bitcoin — Payments under Settings → Admin → Feature visibility',
      paidAfter: 'on regtest with the admin token), then paste the transaction ID and select Publish to registry.',
      noAdmin: 'This browser does not have the admin token, so it cannot pay from the Fabric node wallet. Pay from another wallet, or add the admin token under Settings → Admin.',
      noBitcoinHeading: 'No Bitcoin service',
      noBitcoinBody: 'Bitcoin is not available on this Fabric node, so programs are published without a payment.',
      steps: {
        program: 'Program',
        programDescription: 'Edit the JSON, then request an invoice',
        pay: 'Pay',
        payDescription: 'Pay the registry address',
        publish: 'Publish',
        publishDescription: 'Send the transaction ID to the Fabric node'
      },
      fields: {
        name: 'Name (optional)',
        namePlaceholder: 'For example, Ping test',
        program: 'Program (JSON)',
        fee: 'Registry fee (sats)',
        txid: 'Funding transaction ID (after you pay)',
        txidPlaceholder: '64-character transaction ID'
      },
      invoice: {
        heading: 'Registry invoice',
        body: 'Pay at least this amount to the Fabric node address below, then paste the transaction ID.',
        payAtLeast: (amount) => `Pay at least ${sats(amount)} to`,
        network: (name) => `(network: ${name})`,
        copy: 'Copy address',
        digest: 'Program fingerprint:',
        digestNote: 'If you change the program after this, request a new invoice so the fingerprint still matches.'
      },
      requestInvoice: 'Request registry invoice',
      waitTitle: 'Wait until Bitcoin status is known',
      publish: 'Publish to registry',
      reset: 'Reset program',
      feedback: {
        stillChecking: 'Still checking Bitcoin. Try again in a moment.',
        stillCheckingPublish: 'Still checking Bitcoin. Wait a moment, then publish.',
        badJson: 'The program is not valid JSON. Fix it, or select Reset program.',
        badFee: 'Enter a registry fee above 0 sats.',
        invoiceHint: 'Check that the Fabric node is reachable and Bitcoin is running.',
        invoiceRejected: 'The Fabric node could not create a registry invoice. Try again.',
        invoiceUnexpected: 'The Fabric node sent an unexpected reply to the invoice request. Try again.',
        needInvoice: 'Request a registry invoice first, pay it, then enter the transaction ID.',
        needTxid: 'Enter the ID of the Bitcoin transaction that pays the registry invoice.',
        publishHint: 'Check that this page can reach the Fabric node, then try again.',
        publishRejected: 'The Fabric node did not publish the program.',
        payBefore: 'Pay from',
        payAfter: '(regtest, needs the admin token) or another wallet, then paste the transaction ID and publish again.',
        payOff: 'Pay from another wallet, or turn on Bitcoin — Payments under Settings → Admin → Feature visibility, then paste the transaction ID and publish again.',
        digestHint: 'If you changed the program after requesting the invoice, request a new invoice so they match.',
        published: 'Program published to the Fabric node registry.',
        openIt: 'Open it',
        toRun: 'to run it on the Fabric node.',
        unexpected: 'The Fabric node sent an unexpected reply. Try again.'
      },
      list: {
        steps: (n) => plural(n, 'step'),
        programFallback: 'Program',
        tag: 'Execution',
        open: 'Open',
        openTitle: 'Open to run it in your browser or on the Fabric node',
        transactionTitle: 'Open the registry payment on this Fabric node',
        empty: 'No execution contracts on this Fabric node yet. Publish one with the form above.'
      }
    },
    lightning: {
      heading: 'Payments',
      subheading: 'Lightning and Fabric payment channels this Fabric node holds',
      manage: 'Lightning',
      manageTitle: 'Open the Lightning page to open, pay, or close channels',
      loading: 'Loading payment channels…',
      listLabel: 'Payment channels',
      filtersLabel: 'Show channels',
      filters: { all: 'All' },
      kinds: { lightning: 'Lightning', fabric: 'Fabric' },
      status: {
        active: 'Active',
        offline: 'Peer offline',
        pending: 'Opening',
        closing: 'Closing',
        closed: 'Closed'
      },
      summary: {
        label: 'Channel liquidity',
        capacity: 'Capacity',
        capacityHint: 'In active channels',
        canSend: 'Can send',
        canReceive: 'Can receive',
        channels: 'Channels',
        channelsValue: (active, total) => `${active} of ${total}`,
        channelsHint: 'Active now',
        barHeading: 'Liquidity across active channels'
      },
      legend: {
        local: 'This Fabric node’s balance: can send',
        remote: 'Peers’ balance: can receive'
      },
      bar: {
        aria: (local, localPct, remote, remotePct) => `This Fabric node ${local} (${localPct}%), peer ${remote} (${remotePct}%)`,
        localTitle: (amount, share) => `This Fabric node: ${amount} (${share}%). This Fabric node can send this much.`,
        remoteTitle: (amount, share) => `Peer: ${amount} (${share}%). This Fabric node can receive this much.`,
        empty: 'No balance'
      },
      liquidity: {
        outbound: 'Mostly this Fabric node’s: little room to receive',
        inbound: 'Mostly the peer’s: little room to send'
      },
      liquiditySummary: {
        balanced: 'Balanced: this Fabric node can both send and receive.',
        outbound: 'Mostly this Fabric node’s side: it can send, but has little room to receive. Open a channel toward this Fabric node, or spend through these channels, to make room.',
        inbound: 'Mostly the peers’ side: this Fabric node can receive, but has little to send. Add funds to a channel, or receive payments, to send more.'
      },
      lopsided: (n) => `${n} ${n === 1 ? 'channel is' : 'channels are'} lopsided (more than 80% on one side).`,
      row: {
        capacity: 'Capacity',
        unknownPeer: 'Unknown peer',
        local: (amount, share) => `This Fabric node ${amount} · ${share}`,
        remote: (amount, share) => `Peer ${amount} · ${share}`,
        htlcs: (n) => `${n} pending ${n === 1 ? 'payment' : 'payments'}`,
        busy: 'Updating',
        open: (kind, peer) => `Open ${kind} channel with ${peer}`
      },
      fabricNote: {
        loading: 'Loading Fabric channels…',
        admin: 'Fabric channels are visible to the operator only. Sign in with the admin token to see them.',
        disabled: 'Fabric payment channels are off on this Fabric node. Turn on market channels in the Fabric node settings to use them.',
        unavailable: 'Fabric payment channels are not available on this Fabric node.'
      },
      empty: 'No Lightning channels yet. Open one from the Lightning page.',
      emptyFabric: 'No Fabric channels yet. They open when another Fabric node pays this Fabric node for documents through a channel.',
      emptyAll: 'No payment channels yet. Lightning channels open from the Lightning page; Fabric channels open when another node pays this Fabric node through one.'
    }
  },

  contractView: {
    back: 'All contracts',
    title: 'Contract',
    storageTag: 'Storage',
    executionTag: 'Execution',
    loading: 'Loading contract…',
    error: {
      heading: 'Could not load contract',
      fallback: 'Could not load this contract. Check that the Fabric node is running, then try again.',
      hint: 'If the link is old, the contract may no longer exist. Use All contracts above to find it.'
    },
    empty: 'This contract has no data. It may no longer exist. Use All contracts above to find another.',
    graph: {
      heading: 'Contract diagram',
      description: 'A diagram of this contract built from the details on this page. It shows nothing that is not already here.',
      none: 'No diagram is available for this program. You can still run it below.'
    },
    about: {
      heading: 'How execution contracts work',
      intro: 'Peers can agree on a program, check that each run gives the same result, and tie the Fabric node’s state to Bitcoin:',
      registryLabel: 'Registry:',
      registry: 'When Bitcoin is running, a program is published only after an on-chain payment for its exact contents.',
      runLabel: 'Run check:',
      run: 'The Fabric node returns a fingerprint of each run. Running it in your browser should give the same fingerprint; a difference means the inputs or code differ.',
      checkpointLabel: 'Bitcoin checkpoint (regtest):',
      checkpoint: 'After a successful run on the Fabric node, an operator can record the fingerprint in a Bitcoin transaction from the Fabric node wallet.',
      federationLabel: 'Federation:',
      federationBefore: 'Sidechain updates and Beacon checkpoints need signatures from the signer set on',
      federationLink: 'Beacon Federation',
      federationAfter: '. It does not apply to publishing or running programs.',
      developer: 'Registry: an L1 payment to the Fabric node invoice for a fixed programDigest before CreateExecutionContract accepts the publish. Run: the Fabric node interpreter returns runCommitmentHex, the hash of the canonical trace. Checkpoint: OP_RETURN of that digest from the Fabric node wallet. Federation: enforced only for SubmitSidechainStatePatch and Beacon epoch federationWitness fields.'
    },
    registry: {
      heading: 'Paid on Bitcoin',
      body: 'This program was published with a verified on-chain payment to the Fabric node’s invoice address.',
      checkingHeading: 'Checking the registry payment…',
      checkingBody: 'Comparing the Bitcoin transaction with the registry invoice.',
      verified: 'Registry payment confirmed on Bitcoin',
      failed: 'Payment check did not pass',
      failedBody: 'Check the funding transaction. The Fabric node may still list the contract if it could not check the payment just now.'
    },
    tx: {
      loadFailed: 'Could not load the transaction.',
      notFound: 'This Fabric node has no record of the transaction.'
    },
    verifiedBody: (amount, confirmations, inMempool) => `At least ${sats(amount)} reached the invoice address. Confirmations: ${confirmations != null ? confirmations : 'none yet'}${inMempool ? ' (still waiting in the mempool)' : ''}.`,
    noProgram: {
      heading: 'No program to run',
      body: 'This contract record has no program. It may be an old record or a failed publish. Publish it again from the Contracts page.',
      developer: 'The record has no program object. Check contracts/<id>.json in the Fabric node store.',
      buttonTitle: 'This contract has no program'
    },
    program: {
      heading: 'Program',
      description: 'Run the program in your browser or on the Fabric node, then compare the two fingerprints. On regtest you can record a successful Fabric node run in a Bitcoin transaction.',
      developer: 'Run on Fabric node calls RunExecutionContract through POST /services/rpc (the same methods as WebSocket JSON-RPC). Compare runCommitmentHex with the browser run.',
      runLocal: 'Run in browser',
      runHub: 'Run on Fabric node'
    },
    hubRun: {
      errorHeading: 'Could not run on the Fabric node',
      noProgram: 'This contract has no program, so the Fabric node cannot run it.',
      failed: 'The Fabric node could not run the program.',
      empty: 'The Fabric node sent an empty reply. Try again.',
      hint: 'Check that the Fabric node is reachable, then try again.',
      unreadable: 'The Fabric node sent an unreadable reply. Check that it is running, then try again.',
      signingHeading: 'Signing request not created',
      signingBody: 'The run finished, but the Fabric node did not create a signing request for it. See the raw result below.',
      noFingerprintHeading: 'No run fingerprint',
      noFingerprintBody: 'The Fabric node returned a result without a fingerprint. It may have failed to compute one.',
      rawHeading: 'Raw Fabric node result (JSON)',
      traceHeading: 'Steps the Fabric node ran',
      step: (n, op) => `Step ${n}${op ? ` · ${op}` : ''}`
    },
    localRun: {
      ok: 'Browser run finished',
      failed: 'Browser run failed',
      again: 'Run in browser again'
    },
    fingerprint: {
      heading: 'Run fingerprint',
      notOk: 'This run on the Fabric node did not finish. The fingerprint is shown for comparison, but it can be recorded on Bitcoin only after a successful run.',
      copy: 'Copy fingerprint',
      compare: 'Select Run in browser to compare this fingerprint with your own run.',
      match: 'Matches your browser run.',
      mismatch: 'Does not match your browser run. Reload the page, then run it in the browser again.',
      checking: 'Checking whether this Fabric node can record it on regtest…',
      needAdminBefore: 'Add the admin token in this browser to record this on regtest. Open',
      needAdminLink: 'Settings',
      anchor: 'Record on regtest',
      anchorNote: 'Uses the Fabric node wallet and the admin token. Mine a block first if the wallet is empty.',
      anchorUnavailable: 'Recording a run on Bitcoin works only when this Fabric node runs Bitcoin on regtest.',
      anchorErrorHeading: 'Could not record the run',
      anchorFailed: 'The Fabric node could not record the run.',
      anchorHint: 'This needs regtest and the admin token. Check the Fabric node wallet, then try again.',
      noTxid: 'The Fabric node did not return a transaction ID.',
      viewAnchor: (shortTxid) => `View transaction ${shortTxid}…`
    },
    table: {
      id: 'ID',
      name: 'Name',
      validatedSteps: 'Checked steps',
      digest: 'Program fingerprint',
      registryInvoice: 'Registry invoice address',
      invoiceAmount: 'Invoice amount',
      registryTx: 'Registry payment',
      unconfirmed: 'Unconfirmed',
      confirmations: (n) => plural(n, 'confirmation'),
      statusUnknown: 'Status unknown',
      created: 'Created',
      program: 'Program',
      noProgram: 'This record has no program.'
    },
    storage: {
      heading: 'Details',
      bondHeading: 'Paid on Bitcoin',
      bondBody: 'This contract records the invoice address and amount the Fabric node checked before storing the document. The check below runs again against Bitcoin.',
      bondDeveloper: 'The CreateDistributeInvoice destination and amount checked when CreateStorageContract ran. The check repeats GET /services/bitcoin/transactions/:txid?address=&amountSats=.',
      checkingHeading: 'Checking the storage payment…',
      checkingBody: 'Comparing the Bitcoin transaction with the storage invoice.',
      verified: 'Storage payment confirmed on Bitcoin',
      failed: 'Payment check did not pass',
      failedBody: 'Check the payment transaction. Older contracts may not have invoice details; the payment link below still works when it is there.',
      legacyHeading: 'Older storage contract',
      legacyBody: 'This contract was created before invoice details were saved, so it cannot be checked automatically. Use the payment link to check it yourself.',
      invoice: 'Storage invoice address',
      invoiceAmount: 'Invoice amount',
      document: 'Document',
      viewDocument: 'View',
      payment: 'Payment',
      amount: 'Amount',
      copies: 'Copies requested',
      duration: 'Duration',
      years: (n) => plural(n, 'year'),
      cadence: 'Proof check schedule',
      deadline: 'Proof deadline',
      created: 'Created'
    }
  },

  collaboration: {
    noToken: {
      heading: 'Admin token required',
      bodyBefore: 'Collaboration needs the Fabric node admin token from first-time setup. Add it under',
      link: 'Settings → Admin',
      bodyAfter: ', then come back.'
    },
    title: 'Collaboration',
    subtitle: 'Contacts, shared-signing groups, and invitations',
    notReady: 'Still connecting to the Fabric node. Try again in a moment.',
    remove: 'Remove',
    contacts: {
      heading: 'Contacts',
      needEmailOrPeer: 'Enter an email address, a Fabric Peer ID, or both.',
      email: 'Email',
      emailPlaceholder: 'friend@example.com',
      peerId: 'Fabric Peer ID',
      peerIdPlaceholder: 'id1… (see known peers below)',
      publicKey: 'Public key (optional)',
      publicKeyPlaceholder: 'Hex, 64 or 66 characters',
      add: 'Add contact',
      columns: {
        name: 'Name',
        email: 'Email',
        peerId: 'Fabric Peer ID',
        publicKey: 'Public key',
        actions: 'Actions'
      },
      empty: 'No contacts yet.',
      knownPeers: 'Known peers you can paste:',
      noKnownPeers: 'none yet'
    },
    groups: {
      heading: 'Groups',
      intro: 'A group is a set of keys that sign together. When enough members’ keys are known, the group gets a shared Bitcoin address.',
      name: 'Name',
      threshold: 'Signatures needed (m of n)',
      create: 'Create group',
      memberGroup: 'Group ID',
      memberKey: 'Member public key (hex)',
      addMember: 'Add member',
      columns: {
        name: 'Name',
        id: 'ID',
        threshold: 'Signatures needed',
        members: 'Members',
        actions: 'Actions'
      },
      preview: 'Preview',
      empty: 'No groups yet.'
    },
    preview: {
      heading: (groupId) => `Shared address for ${groupId}`,
      readiness: 'Readiness:',
      missing: (n) => `Missing ${plural(n, 'key')}`,
      ready: 'Ready',
      mOfN: (m, n) => `${m} of ${n}`,
      receiveHeading: 'This group can receive funds',
      receiveAddress: 'Taproot receive address:',
      copyAddress: 'Copy receive address',
      copiedAddress: 'Address copied',
      federationHeading: 'Use as federation',
      federationBody: 'This group can serve as your federation’s signer set. Vault address for the same signers:',
      useForFederation: 'Use this group for the federation',
      noValidators: 'This group has no signer keys yet.',
      saveFailed: 'Could not save the federation signers. Try again.',
      saved: (m, n, groupId) => `Federation set to ${m} of ${n} signers from group ${groupId}.`,
      copyValidators: 'Copy signer keys',
      copiedValidators: 'Signer keys copied',
      openFederation: 'Open federation settings'
    },
    invitations: {
      heading: 'Invitations',
      needRecipient: 'Enter an email address, a recipient Fabric Peer ID, or both.',
      email: 'Email (optional)',
      emailPlaceholder: 'invitee@example.com',
      peer: 'Recipient Fabric Peer ID (optional)',
      peerPlaceholder: 'id1…',
      group: 'Group (optional)',
      groupPlaceholder: 'Choose a group',
      noGroup: 'No group',
      groupOption: (name, id) => `${name} (${id})`,
      send: 'Send invitation',
      columns: {
        email: 'Email',
        recipient: 'Recipient peer',
        group: 'Group',
        status: 'Status',
        expires: 'Expires',
        id: 'ID',
        actions: 'Actions'
      },
      status: {
        accepted: 'Accepted',
        declined: 'Declined',
        expired: 'Expired',
        pending: 'Pending'
      },
      empty: 'No invitations yet.'
    },
    handoff: {
      heading: 'Use this group in a contract',
      bodyBefore: 'Use this preview when you write a contract’s signing policy on the',
      link: 'Contracts',
      bodyAfter: 'page.',
      copyPreview: 'Copy preview (JSON)',
      copiedPreview: 'Preview copied',
      copyFingerprint: 'Copy policy fingerprint',
      copiedFingerprint: 'Fingerprint copied',
      copyDescriptor: 'Copy Taproot descriptor',
      copiedDescriptor: 'Descriptor copied'
    }
  },

  collaborationInvite: {
    title: 'Collaboration invitation',
    body: 'A connected peer invited you to collaborate.',
    recipient: (who) => `Recipient: ${who}.`,
    group: (id) => `Group: ${id}.`,
    from: 'From peer:',
    missingAccept: 'This invitation has no accept link. Ask the sender to invite you again.',
    missingDecline: 'This invitation has no decline link. Ask the sender to invite you again.',
    acceptFailed: (status) => `Could not accept the invitation (HTTP ${status}). Try again.`,
    declineFailed: (status) => `Could not decline the invitation (HTTP ${status}). Try again.`,
    accepted: 'Invitation accepted.',
    declined: 'Invitation declined.',
    toastHeader: 'Collaboration',
    accept: 'Accept',
    decline: 'Decline'
  }
};
