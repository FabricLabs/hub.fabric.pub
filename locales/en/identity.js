'use strict';

module.exports = {
  manager: {
    title: 'Fabric identity',
    introPostSetup: 'Create or restore the keys this browser signs with. The Fabric node starts with account 0 on this Fabric node’s Bitcoin network; you can switch accounts or networks later from the identity menu without a new recovery phrase.',
    introUses: 'While your key is unlocked in this browser, the Wallet chip in the top bar, Bitcoin receive addresses, and',
    introDocuments: 'documents',
    introDocumentsAfter: '(encrypting, publishing, and paid distribution) use this identity.',
    introDerivation: 'How this Fabric node derives your Bitcoin addresses is explained under',
    introDerivationLink: 'Bitcoin wallet',
    introReopen: 'To come back here, choose Manage identity in the identity menu, or open',
    introReopenSettings: 'Settings',
    introReopenAfter: '→ Fabric identity.',
    idLabel: 'Fabric ID',
    accountLabel: (n, network) => `Account ${n} on ${network}`,
    passportSigning: 'Signed in with Fabric Passport. Your keys stay in Passport, and this browser holds only a session for your Fabric ID. Passport does not sign Fabric node actions yet: to send, publish, or chat from this browser, restore your recovery phrase or a backup file here.',
    passportShowWallet: 'Show my wallet here',
    settingsLink: 'Settings',
    securityLink: 'Security',
    linkedSigners: 'Passport, GoonCitizen, and this Fabric node can sign for each other once you pair them in Passport (Linked signers). You manage this Fabric node\'s linked signers and its signing rules on',
    keyStatus: {
      label: 'Private key:',
      unlocked: 'unlocked in this browser.',
      lockedPassword: 'locked. Unlock it with your password below.',
      session: 'not in this browser. Your keys stay in Passport.',
      autoLockIn: (n) => `It locks automatically about ${n} after you unlock.`,
      autoLockOff: 'Automatic locking is off. Use Lock identity below when you are done.'
    },
    autoLock: {
      label: 'Lock automatically after',
      off: 'Never (lock manually)',
      minutes: (n) => `${n} minutes`,
      hours: (n) => (n === 1 ? '1 hour' : `${n} hours`),
      hint: 'Removes your private keys from memory this long after you unlock, while this tab stays open.'
    },
    copyId: 'Copy Fabric ID',
    lock: 'Lock identity',
    backup: {
      download: 'Download backup file',
      downloadTitle: 'Your keys, locked with your password. Restoring it needs the same password.',
      note: 'The backup file is locked with the password you unlock with. It does not contain your recovery phrase.',
      exportFailed: 'Could not create the backup file. Try again.'
    },
    passwords: {
      tooShort: (min) => `Use a password of at least ${min} characters.`,
      mismatch: 'The passwords do not match. Type them again.'
    },
    lockPassword: {
      password: 'Password for this browser',
      confirm: 'Confirm password',
      hint: (min) => `At least ${min} characters. It locks your keys in this browser and in backup files, and you need it every time you unlock. It is not part of your recovery phrase: if you forget it, restore from your recovery phrase.`
    },
    passphrase: {
      label: 'Extra passphrase (optional)',
      placeholder: 'Only if you want one',
      hint: 'Some wallets call it a 25th word. It changes which keys your recovery phrase makes, so you need it, with the phrase, to restore. Leave it empty if you are not sure.'
    },
    unlock: {
      password: 'Password',
      hint: 'The password you chose when you created or restored this identity in this browser.',
      submit: 'Unlock identity',
      missing: 'Enter your password to unlock.',
      failed: 'Could not unlock. Check your password and try again. If it still fails, restore from your recovery phrase.',
      noStorage: 'This browser does not allow local storage, so your identity cannot be saved here.',
      noStored: 'No identity is saved in this browser.'
    },
    forget: {
      button: 'Remove identity',
      title: 'Remove this identity from this browser?',
      warning: 'This permanently deletes the keys and documents stored in this browser.',
      recover: 'You can restore this identity later only with your recovery phrase (and extra passphrase, if you used one) or a backup file and its password. Without them, this identity and its documents cannot be recovered.',
      question: 'Do you want to continue?',
      confirm: 'Delete identity and documents'
    },
    create: {
      title: 'Create a new identity',
      intro: 'Your keys are made on this device and are not sent anywhere.',
      phraseTitle: 'Save your recovery phrase',
      body: 'Your recovery phrase is the only way to restore this identity if you clear this browser or lose this device. Fabric cannot recover it for you, and this browser does not keep it after this step.',
      keepSafe: 'Write it on paper or save it in a password manager, and keep it offline and private. Anyone who has it controls this identity and its funds. Never type it into a website or share it with anyone, including support.',
      phraseLabel: 'Recovery phrase',
      phraseNote: '12 words. Most wallets can restore from these.',
      phraseHidden: 'Hidden. Choose Show recovery phrase to see it.',
      showPhrase: 'Show recovery phrase',
      hidePhrase: 'Hide recovery phrase',
      copyPhrase: 'Copy recovery phrase',
      copyPhraseTitle: 'Show the phrase first so you can check what you copy.',
      regenerate: 'Generate a different recovery phrase',
      acknowledge: 'I have saved my recovery phrase, and my extra passphrase if I chose one. I understand this identity cannot be recovered without them.',
      submit: 'Create identity',
      submitTitle: 'Confirm that you saved your recovery phrase first.',
      failed: 'Could not create your identity. Try again.'
    },
    chooser: {
      prompt: 'How do you want to log in?',
      passport: 'Log in with Passport',
      passportTitle: 'Approve the login in the Fabric Passport browser extension.',
      hubSelf: 'Sign in as this Fabric node',
      hubSelfTitle: 'Use this Fabric node’s own Fabric identity in this window.',
      generate: 'Create new identity',
      backup: 'Load from backup',
      restore: 'Restore from recovery phrase',
      restoreTitle: 'Restore the same keys as other BIP39 wallets from your recovery words.',
      masterKey: 'Use a master private key',
      masterKeyTitle: 'Bring a master xprv from another wallet, a hardware export, or fabric setup.'
    },
    backToChooser: 'Back to login options',
    importBackup: {
      title: 'Load from backup',
      intro: 'Choose a Fabric identity backup file (.json), then enter the password it was locked with.',
      fileLabel: 'Backup file',
      passwordLabel: 'Password',
      submit: 'Load and unlock',
      missingFile: 'Choose a backup file first.',
      notBackup: 'This file is not a Fabric identity backup. Older backup files cannot be loaded: restore from your recovery phrase instead.',
      failed: 'Could not unlock this backup. Check the password and try again.',
      readFailed: 'Could not read the file. Choose it again.'
    },
    restore: {
      title: 'Restore from recovery phrase',
      howTitle: 'Before you start',
      how: [
        'Enter your recovery phrase, usually 12 or 24 words. If you added an extra passphrase when the wallet was created (sometimes called a 25th word), enter it too.',
        'Then choose a password for this browser. It locks your keys here; it is not part of your recovery phrase.',
        'A wrong or missing extra passphrase does not show an error. It restores a different identity instead. After restoring, check that your Fabric ID or an address matches what you expect.'
      ],
      safety: 'Only type your recovery phrase on a device you trust, and never on a website you did not open yourself.',
      phraseLabel: 'Recovery phrase',
      phrasePlaceholder: 'Enter your words separated by spaces',
      replace: 'Replace the identity already saved in this browser',
      submit: 'Restore and unlock',
      failed: 'Could not restore from this recovery phrase. Check the words and try again.',
      existing: 'An identity is already saved in this browser. Tick Replace to overwrite it.'
    },
    masterKey: {
      title: 'Use a master private key',
      howTitle: 'Before you start',
      how: [
        'Paste a master (root) extended private key: it starts with xprv or tprv and sits at depth 0. A child key, an account key (m/84\'/…), or a public key will not work.',
        'Every account, wallet, cosigner, and site key on this Fabric node derives from it, the same way Passport and other Fabric apps derive theirs.',
        'Then choose a password for this browser. The key is sealed with it; nothing unsealed is stored.'
      ],
      safety: 'Anyone who sees this key controls every coin and identity derived from it. Only paste it on a device you trust.',
      keyLabel: 'Master private key',
      keyPlaceholder: 'xprv9s21ZrQH143K…',
      submit: 'Seal and unlock',
      failed: 'Could not use this master key.',
      existing: 'An identity is already saved in this browser. Tick Replace to overwrite it.'
    },
    login: {
      verifyFailed: 'Could not verify the sign-in. Try again.',
      passportTimeout: 'Passport did not approve the sign-in in time. Try again.',
      passportRejected: 'Passport did not approve the sign-in.',
      passportMissing: 'Fabric Passport was not detected. Install or enable the extension, then reload this page.',
      passportOutdated: 'Update Fabric Passport to sign in here. This Fabric node uses Passport v2.',
      passportBusy: 'Passport is already showing a sign-in. Approve or decline it there first.',
      passportPurpose: 'Sign in to this Fabric node'
    },
    saveFailed: 'Could not save your identity in this browser. Try again.',
    errorTitle: 'Something went wrong'
  },
  accountControls: {
    label: 'Fabric account',
    networkLabel: 'Network',
    option: (n) => `Account ${n}`,
    networks: {
      mainnet: 'Mainnet',
      testnet: 'Testnet',
      testnet4: 'Testnet4',
      signet: 'Signet',
      regtest: 'Regtest'
    },
    title: 'Each account and network has its own identity, wallet, and cosigner key, all from the same recovery phrase.',
    blockedLocked: 'Unlock your identity with your password to switch to an account or network you have not used yet.',
    blockedSession: 'Passport sessions cannot switch accounts here. Switch accounts in Passport.',
    switchFailed: 'Could not switch accounts. Unlock your identity and try again.'
  },
  postSetupWizard: {
    title: 'Create your Fabric identity',
    intro: 'Generate a new key or restore one below to finish. You can skip this and open the identity menu from the top bar at any time.',
    skip: 'Skip for now'
  },
  adminTokenNotice: {
    title: 'Fabric node admin token saved',
    body: 'Setup saved an admin token in this browser. It authorizes operator actions on this Fabric node, such as regtest block generation and some settings changes. It is not your Fabric signing identity.',
    next: 'Next, generate or restore your Fabric keys below. They sign your wallet payments, documents, and messages.'
  },
  onboarding: {
    title: 'Set up your Fabric node',
    finishLater: 'This Fabric node needs setup before you can use it. To stop for now, close this tab. Nothing is saved until you choose Complete setup, and setup starts again from the beginning the next time you open the Fabric node.',
    steps: {
      checks: { title: 'System', description: 'Bitcoin, Lightning, Tor, and Fabric' },
      intro: { title: 'Welcome', description: 'What this Fabric node does' },
      node: { title: 'Node', description: 'Name and network access' },
      bitcoin: { title: 'Bitcoin', description: 'Network and Bitcoin Core' }
    },
    networks: {
      regtest: 'Regtest (local development)',
      signet: 'Signet (public test coins)',
      testnet: 'Testnet (public testing)',
      mainnet: 'Mainnet (real bitcoin)'
    },
    intro: {
      title: 'Welcome to Fabric Hub',
      adminToken: 'Finishing setup creates an admin token for this Fabric node. It is kept in this browser only, never on the server, and lets you change operator settings later.',
      storeDeveloper: 'Setup writes the Fabric node settings to stores/hub/STATE.',
      about: 'Hub is a desktop application for managing your Fabric node. Your Fabric node connects you to the Fabric network: it finds peers, helps browsers connect to each other, and stores documents. It needs Bitcoin, which it runs for you, and supports Lightning for creating and managing payment channels. Next you will name your Fabric node, choose who can reach it, and pick Bitcoin Core options.',
      loppBefore: 'The Bitcoin options follow the beginner settings in Jameson Lopp’s',
      loppLink: 'Bitcoin Core Config Generator',
      loppAfter: ', one section at a time. A Bitcoin node run by the Fabric node does not relay unconfirmed transactions unless you turn that on.',
      resetTitle: 'Starting over later',
      resetExternal: 'This desktop window is connected to a Fabric node that is already running on this computer, so setup uses that Fabric node’s data. To start over, quit the other Fabric node first.',
      resetExternalDeveloper: 'The running Fabric node usually uses stores/hub in the repository (from npm start). You can also restart the desktop app with FABRIC_DESKTOP_ALWAYS_SPAWN_HUB=1. Deleting files in the checkout has no effect while the running Fabric node still has IS_CONFIGURED in memory.',
      resetDesktop: 'To start over, quit Fabric Hub and delete its data folder (choose Reveal Hub data folder in the tray menu to find it), or use Admin → Self-destruct.',
      resetDesktopDeveloper: (folder) => `Data folder: ${folder}. Desktop data is separate from the git checkout. From the repository, npm run reset:stores clears both the command-line and desktop Fabric node data, including the legacy Electron profile.`,
      resetCli: 'To start over, stop the Fabric node, clear its data with the reset command, and start the Fabric node again. This setup then opens again.',
      resetCliDeveloper: 'npm run reset:stores clears the command-line stores/hub, the desktop Fabric Hub data, and the legacy Electron profile. Desktop data is not in the git checkout; on macOS it is in ~/Library/Application Support/Fabric Hub/stores/hub.',
      resetChain: 'The reset also deletes Bitcoin and Lightning chain data and logs unless you choose to keep them.',
      resetChainDeveloper: 'npm run reset:stores removes stores/bitcoin-*, stores/lightning/, and logs. Add --setup-only to keep chain data.'
    },
    node: {
      name: 'Node name',
      namePlaceholder: 'For example, My Fabric node',
      share: 'Share this Fabric node on your local network',
      shareHint: 'Off keeps the dashboard reachable only from this computer. The desktop app starts that way until you turn this on.',
      shareDeveloper: 'On binds HTTP to 0.0.0.0. The FABRIC_HUB_INTERFACE environment variable overrides this on restart.',
      tor: 'Also serve this Fabric node as a Tor onion service',
      torHint: 'People can reach this Fabric node through Tor Browser at a .onion address, without learning where it runs. Tor must be installed on this computer.',
      torDeveloper: 'The Fabric node runs its own tor process with a key kept in stores/hub/tor. Onion visitors never get this computer\'s local privileges. FABRIC_TOR, FABRIC_TOR_MODE=control, and FABRIC_TOR_CONTROL_PORT override this on restart.',
      disk: 'Document storage limit (MB)',
      diskHint: 'The most disk space this Fabric node uses for documents. It also limits document purchases.',
      cost: 'Price per byte (sats)',
      costHint: 'The minimum price for serving a document, per byte. 0.01 is about 10,000 sats per MB.',
      secret: 'Operator setup secret',
      secretHint: 'This Fabric node is protected by a setup secret. Enter it to finish setup. If you do not have it, ask the person who started the Fabric node.',
      secretDeveloper: 'The same value as FABRIC_HUB_SETUP_UI_SECRET on the server.'
    },
    bitcoin: {
      sections: {
        network: 'Network',
        core: 'Bitcoin Core',
        lightning: 'Lightning',
        binaries: 'Node software'
      },
      preset: 'Starting preset',
      network: 'Bitcoin network',
      managed: 'Run a Bitcoin node for this Fabric node (bitcoind)',
      rpcHost: 'Bitcoin RPC host',
      rpcPort: 'Bitcoin RPC port',
      rpcPortHint: 'Defaults: regtest 18443, signet 38332, testnet 18332, mainnet 8332.',
      rpcUser: 'Bitcoin RPC username',
      rpcPassword: 'Bitcoin RPC password',
      listen: 'Accept incoming connections from other Bitcoin nodes. Off matches Lopp’s home and Raspberry Pi default.',
      txrelay: 'Relay unconfirmed transactions',
      txrelayHint: 'Off is the Fabric node default: the node only downloads blocks, so other nodes cannot fill its mempool. Wallet features still work. Lightning needs relay and turns it on.',
      txrelayDeveloper: 'Off starts Bitcoin Core with -blocksonly=1. Bitcoin Core 29 has no -txrelay flag.',
      prune: 'Prune block storage (MiB, 0 keeps all blocks)',
      pruneHint: 'The smallest prune size is 550 MiB. Pruning cannot be combined with the transaction index or Lightning.',
      txindex: 'Keep a transaction index (txindex). Lightning needs it; it is not available while pruning.',
      dbcache: 'Database cache (MiB)',
      maxConnections: 'Maximum peer connections',
      uploadTarget: 'Daily upload limit (MiB, 0 for no limit)',
      uploadTargetHint: 'Lopp’s low-bandwidth setting caps daily upload so a home connection is not saturated.',
      lightningManaged: 'Run a Lightning node for this Fabric node (lightningd)',
      lightningHint: 'Optional. Needs a Bitcoin node run by this Fabric node, with no pruning, a transaction index, and transaction relay.',
      lightningPlatform: 'Official Core Lightning downloads are for Linux x86_64. On macOS the Fabric node uses Homebrew when it is installed.',
      lightningSocket: 'Lightning RPC socket path',
      lightningSocketPlaceholder: '/path/to/lightningd.sock',
      regtestNote: 'Regtest is a private chain on this computer. Lightning is optional.',
      testnetNote: 'Signet and testnet run a Bitcoin node on this computer. Signet blocks arrive about once a minute; testnet blocks are irregular and the network can be unstable.'
    },
    binaries: {
      title: 'Node software',
      check: 'Check for updates',
      pinned: (bitcoinVersion, withLightning, platform) => `The Fabric node installs a pinned Bitcoin Core${bitcoinVersion ? ` ${bitcoinVersion}` : ''}${withLightning ? ' and Core Lightning' : ''} for ${platform}.`,
      platformFallback: 'this platform',
      checkExplain: 'Check for updates compares the publishers’ latest releases and checksums with this pin and with what is installed. It downloads the pinned version only when something is missing. Newer releases are listed, not installed.',
      component: 'Component',
      local: 'Installed',
      pin: 'Pinned',
      remote: 'Latest release',
      status: 'Status',
      bitcoinCore: 'Bitcoin Core',
      coreLightning: 'Core Lightning',
      installed: 'Installed',
      notInstalled: 'Not installed',
      matchesPin: 'Matches pin',
      differsFromPin: 'Different from pin',
      notAvailable: 'Not available on this platform',
      newerSuffix: 'newer release available',
      pinMismatch: (version) => `The official checksums for Bitcoin Core ${version} do not match the checksum pinned in this Fabric node. Check the download source before you continue.`,
      remoteError: (reason) => `Could not check Bitcoin Core releases: ${reason}`,
      working: 'Working…',
      downloadingPercent: (file, percent) => `Downloading ${file} (${percent}%)…`,
      downloading: (file) => `Downloading ${file}…`,
      extracting: (component) => `Extracting ${component}…`,
      extractingArchive: 'Extracting archive…',
      fetching: (file) => `Fetching ${file}…`,
      checking: 'Checking for updates…',
      installing: 'Installing node software…'
    },
    apply: {
      downloading: 'Downloading node software…',
      writing: 'Writing Fabric node settings…',
      saving: 'Saving settings…',
      confirming: 'Checking that the settings were saved…',
      finishing: 'Finishing setup…'
    },
    errors: {
      title: 'Setup could not continue',
      secretMissing: 'Enter the operator setup secret on the Node step to continue.',
      downloadFailed: (status) => `Could not download node software (status ${status}). Check your internet connection, then try again.`,
      bitcoinDownloadFailed: 'Could not download Bitcoin Core. Check your internet connection, then try again.',
      lightningFailed: 'Could not install Core Lightning. Turn off the Lightning node or install Core Lightning yourself, then try again.',
      checkFailed: (status) => `Could not check for updates (status ${status}). Try again later.`,
      notConfirmed: 'The Fabric node did not confirm the new settings in time. Check the Fabric node log, then try again.',
      setupFailedStatus: (status) => `Setup failed (status ${status}). Check the Fabric node log, then try again.`,
      setupFailed: 'Setup failed. Check the Fabric node log, then try again.',
      htmlResponse: 'The Fabric node sent a web page instead of a setup response. Check that the Fabric node is running and that any proxy points to it, then try again.'
    },
    next: 'Next',
    complete: 'Complete setup'
  },
  security: {
    title: 'Security',
    pathNote: 'The browser paths /sessions and /security open this page. The sign-in API is served at /sessions.',
    related: 'Related:',
    payments: 'Bitcoin payments',
    paymentsNote: 'receive, send from the Fabric node wallet, or use Payjoin',
    paymentsHidden: 'Bitcoin payments is hidden from the menu. Turn on Bitcoin — Payments under Settings → Admin → Feature visibility to show it',
    documents: 'Documents',
    documentsNote: 'distribution payments and hosting proposals show extra guidance when this browser has no signing key',
    signers: {
      title: 'Linked signers',
      intro: 'Apps you paired with this Fabric node from Passport. Each keeps its own key and asks the others to sign only what you allow. A linked signer can sign what you granted it until you revoke it here.',
      adminOnly: 'Linked signers are managed with this Fabric node\'s admin token. Sign in as the operator to see them.',
      pairHint: 'To pair, open Passport → Linked signers → Pair with a Fabric node, on the desktop where this Fabric node runs. Both screens show the same code; approve it in the Fabric node\'s window.',
      developer: 'Pairing and grants are Fabric messages (DELEGATION_LINK_OFFER, DELEGATION_GRANT, DELEGATION_REVOKE). This Fabric node key:',
      given: 'Allowed to ask this Fabric node',
      received: 'This Fabric node may ask',
      none: 'None yet.',
      scopes: { identity: 'your identity', passport: 'site sign-ins', federation: 'shared wallets' },
      revoked: 'revoked',
      revoke: 'Revoke',
      revokeFailed: 'Could not revoke. Try again.',
      rulesLink: 'Signing rules',
      requestsLink: 'Requests waiting'
    },
    summary: 'Your sign-in to this Fabric node, and the apps linked to sign with it. When you sign in with Passport, your keys stay in Passport and this browser holds only a session.',
    session: {
      title: 'Signed in with Passport',
      on: (signer) => `This browser is signed in to this Fabric node. ${signer} signed the sign-in.`,
      off: 'This browser is not signed in with Passport. Open the identity menu and choose Log in with Passport.',
      signers: { passport: 'Passport', hub: 'Fabric Hub desktop', gooncitizen: 'GoonCitizen' },
      identity: 'Identity:',
      network: (network) => `Network: ${network}`,
      walletShared: 'You shared your wallet with this sign-in, so this Fabric node can show its balance.',
      walletNotShared: 'You did not share your wallet. This Fabric node knows your identity only.',
      expires: (when) => `Ends ${when}`,
      end: 'Sign out',
      endFailed: 'Could not sign out. Try again.'
    }
  },
  messagePrompt: {
    title: 'Fabric message',
    fromContract: 'An execution contract run on this Fabric node asks for this message to be signed.',
    contentsHeading: 'Message contents',
    signers: (n) => `Other signers to notify: ${n}`,
    type: 'Type',
    bytes: (n) => `${Number(n).toLocaleString()} bytes`,
    author: 'Author',
    signedBy: 'Signed by',
    unsigned: 'Not signed — anyone could have made this message.',
    noBody: 'This message has no body.',
    viewOnly: 'This is for review only. Opening a Fabric link never signs anything or signs you in.',
    needsKey: 'Signing this needs your full key. Unlock or import your identity in this browser, then sign it from the contract page.',
    developer: 'Opaque fabric:<frame> link, fabric://message?hex=… link, or a contract run’s sign request.'
  },
  qrScanner: {
    title: 'Scan QR code',
    hint: 'Point your camera at a Bitcoin address or Lightning invoice QR code.',
    cameraFailed: 'Could not open the camera. Allow camera access for this page in your browser, then try again.'
  },
  home: {
    title: 'Identity',
    summary: 'Your master key, the accounts it derives, and which key each site sees. Labels and notes stay in this browser.',
    labelField: 'Label',
    noteField: 'Note',
    save: 'Save',
    copy: 'Copy public key',
    unknownKey: 'Not known yet',
    saveFailed: 'Could not save to this browser’s storage.',
    storageNote: 'Labels, notes, and site links are kept in this browser unencrypted. They hold public keys and your own text, never a private key. Forgetting or replacing the identity clears them.',
    master: {
      title: 'Master key',
      subtitle: 'Every account, wallet, cosigner, and site key on this page derives from this one key.',
      unlocked: 'Unlocked',
      locked: 'Locked',
      passport: 'Held by Passport',
      none: 'No identity',
      noneBody: 'This browser has no Fabric identity yet. Create one, restore it from a recovery phrase, or bring a master private key you already have.',
      passportBody: 'You are signed in with Fabric Passport. Its master key stays in Passport, so the accounts and site keys are managed there.',
      create: 'Create or restore',
      useMaster: 'Use a master private key',
      fingerprint: 'Fingerprint',
      fromNotes: '(saved earlier; unlock to check)',
      rootXpub: 'Root public key',
      reveal: 'Show',
      xpubWarning: 'The root xpub reveals every public key and address this master derives. Share it only with software you trust to watch all of them.',
      accounts: 'Accounts in this browser',
      unlockToSee: 'Unlock to see',
      labelPlaceholder: 'e.g. Ledger backup, Work seed',
      otherMaster: 'These labels and notes were saved for a different master key.',
      clearNotes: 'Clear them',
      unlock: 'Unlock',
      manage: 'Lock, back up, or forget',
      walletLink: 'Bitcoin wallet',
      unverified: 'While locked, the public keys shown come from this browser’s cache and are not checked against the master. Unlock to verify them.'
    },
    accounts: {
      title: 'Accounts',
      subtitle: 'Each account and network pair has its own Fabric identity, wallet, and cosigner key.',
      label: 'Account',
      network: 'Network',
      identity: 'Identity key',
      sites: 'Sites',
      current: 'Current',
      switch: 'Switch',
      details: 'Show keys',
      hide: 'Hide keys',
      fabricId: 'Fabric ID',
      addIndex: 'Account number',
      add: 'Derive and switch',
      unlockToAdd: 'Unlock to derive',
      addHint: 'Any account number derives from the master. Once used, an account stays listed here, so it can be shown while locked.',
      badIndex: 'Enter an account number of 0 or more.'
    },
    roles: {
      identity: 'Identity key',
      cosigner: 'Cosigner key'
    },
    wallet: {
      segwit: 'SegWit wallet (BIP84)',
      taproot: 'Taproot wallet (BIP86)',
      standard: 'Legacy wallet (BIP44)'
    },
    sites: {
      title: 'Sites',
      subtitle: 'Which Fabric key each website or Fabric node sees when you sign in with Passport.',
      origin: 'Site',
      kind: 'Identity shown',
      account: 'Account',
      pubkey: 'Public key',
      add: 'Link site',
      remove: 'Remove link',
      empty: 'No sites linked yet. Add the sites you sign in to, to see the key each one knows you by.',
      noAccount: 'Choose an account first.',
      unlockToDerive: 'Unlock to derive'
    },
    kinds: {
      main: 'Account identity',
      pairwise: 'Site’s own key',
      manual: 'Other key'
    },
    kindHelp: {
      main: 'The site saw your account identity, the same key every such site sees.',
      pairwise: 'Passport’s default: a key only this site sees, derived from the site’s origin, so sites cannot link you. For a Fabric node you signed in to by its key, enter fabric-peer:<hub key>.',
      manual: 'Any other key the site saw, such as a linked signer’s. Paste its public key.'
    },
    keys: {
      title: 'Find a key',
      subtitle: 'Paste a public key to see where it comes from, and label keys you meet elsewhere.',
      lookup: 'Public key',
      invalid: 'Enter a 33-byte compressed public key (66 hex characters starting with 02 or 03).',
      noMatch: 'Not derived by any account or linked site here.',
      edit: 'Edit label',
      match: (kind, label, network, account, scope) => {
        const where = network ? ` (${network} #${account})` : '';
        if (kind === 'identity') return `Identity key of ${label}${where}`;
        if (kind === 'cosigner') return `Cosigner key of ${label}${where}`;
        if (kind === 'labelled') return `Labelled: ${label}`;
        return `Key shown to ${scope}${where}`;
      }
    }
  }
};
