'use strict';

const fs = require('fs');
const path = require('path');
const webpack = require('webpack');

const browserCrypto = require.resolve('@fabric/http/functions/browserCrypto');

/** When @fabric/* is npm-linked, transitive deps live under the clone; webpack must see them too. */
function linkedFabricResolvePaths () {
  const hubs = path.join(__dirname, 'node_modules');
  const out = [];
  for (const pkg of ['@fabric/core', '@fabric/http']) {
    let p = path.join(hubs, pkg);
    try {
      p = fs.realpathSync(p);
    } catch (_) {
      continue;
    }
    const nested = path.join(p, 'node_modules');
    if (fs.existsSync(nested)) out.push(nested);
  }
  return out;
}

/** @fabric/http `assets/` so dev server can serve `semantic.min.css` + `/themes/...` (same paths as the Hub’s second static root). */
function resolveFabricHttpAssetsDir () {
  try {
    const main = require.resolve('@fabric/http');
    const dir = path.join(path.resolve(path.dirname(main), '..'), 'assets');
    const check = path.join(dir, 'semantic.min.css');
    if (fs.existsSync(check)) {
      return fs.realpathSync(dir);
    }
  } catch (_) { /* not installed */ }
  return null;
}

const TerserPlugin = require('terser-webpack-plugin');
const BundleAnalyzerPlugin = require('webpack-bundle-analyzer').BundleAnalyzerPlugin;
const { hubDevProxyOnError } = require('./functions/hubDevProxyOnError');

module.exports = (env, argv) => {
  const mode = (argv && argv.mode) || 'production';
  const hubProxyOrigin = process.env.FABRIC_HUB_DEV_PROXY
    || `http://127.0.0.1:${process.env.FABRIC_HUB_PORT || 8080}`;

  const devServerStatic = [
    {
      directory: path.join(__dirname, 'assets'),
      publicPath: '/',
      watch: true
    }
  ];
  const fabricHttpAssets = resolveFabricHttpAssetsDir();
  if (fabricHttpAssets) {
    devServerStatic.push({
      directory: fabricHttpAssets,
      publicPath: '/',
      watch: true
    });
  } else {
    // eslint-disable-next-line no-console
    console.warn(
      '[webpack] @fabric/http assets/ not found (expected semantic.min.css). Install the package or `npm run link:fabric` ' +
        'and run `npm run build:semantic` in the fabric-http clone.'
    );
  }

  return {
  mode,
  devtool: mode === 'production' ? false : 'eval-source-map',
  entry: './scripts/browser.js',
  // Sequential processing to avoid intermittent race conditions (concatenateModules
  // is already disabled for similar reasons with @msgpack/msgpack). Trades build speed for reliability.
  parallelism: 1,
  output: {
    path: path.resolve(__dirname, 'assets/bundles'),
    filename: 'browser.min.js',
    publicPath: '/bundles/',
    clean: mode === 'production'
  },
  cache: false,
  experiments: {
    asyncWebAssembly: true
  },
  optimization: {
    // Disable module concatenation to avoid intermittent "Cannot read properties of undefined (reading 'module')"
    // when bundling ESM packages like @msgpack/msgpack
    concatenateModules: false,
    minimize: true,
    minimizer: [
      new TerserPlugin({ parallel: false })
    ]
  },
  module: {
    rules: [
      {
        test: /\.wasm$/,
        type: 'webassembly/async'
      },
      {
        test: /\.(js|jsx)$/,
        exclude: /node_modules/,
        use: {
          loader: 'babel-loader',
          options: {
            // Babel 8 defaults: preset-react's automatic runtime injects
            // `react/jsx-(dev-)runtime` imports, and the `module` source type
            // then turns CommonJS files into ES modules (webpack throws on
            // `module.exports =`). Keep Babel 7's classic JSX and let files
            // without import/export stay scripts.
            sourceType: 'unambiguous',
            presets: ['@babel/preset-env', ['@babel/preset-react', { runtime: 'classic' }]]
          }
        }
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader']
      }
    ]
  },
  resolve: {
    // `.json` matches Node: @fabric/core contracts require extensionless
    // settings (`../settings/test` → settings/test.json).
    extensions: ['.js', '.jsx', '.json'],
    // Prefer CJS over ESM when resolving package exports (avoids secp256k1 "exports is not defined"
    // and react-router@7 `.mjs` interop failures under webpack).
    // 'browser' before 'node' so @noble/hashes uses crypto.js not cryptoNode.js (avoids node:crypto error)
    // Include 'browser' so react-dom/server resolves to server.browser.js (avoids TextEncoder error)
    // Omit 'node' so @noble/hashes/crypto resolves to browser crypto.js not cryptoNode.js
    // Omit 'import' so package `exports` do not prefer ESM `.mjs` over CJS `.js`.
    conditionNames: ['require', 'browser', 'default'],
    // Allow imports without extensions (fixes process/browser in @msgpack/msgpack ESM)
    fullySpecified: false,
    // Prefer hub's node_modules so linked @fabric/core uses the same copies of
    // readable-stream, hash-base, md5.js, etc. Avoids "call is not a function"
    // from duplicate or mis-resolved modules when npm linking.
    modules: [path.resolve(__dirname, 'node_modules'), ...linkedFabricResolvePaths(), 'node_modules'],
    // Match @fabric/core: Hub pins @noble/hashes@2 (see package.json). bitcoinjs-lib, bip32, and
    // bs58check still require @noble/hashes/* entrypoints that existed in noble-hashes@1 only;
    // map those names to the v2 modules (no duplicate noble versions).
    alias: {
      // bitcoinjs-lib@6 deep-imports bip174@2 paths; npm link hoists bip174@3
      // whose package "exports" only expose ".". Files still exist on disk.
      'bip174/src/lib/converter/varint': path.resolve(__dirname, 'node_modules/bip174/src/lib/converter/varint.js'),
      'bip174/src/lib/utils': path.resolve(__dirname, 'node_modules/bip174/src/lib/utils.js'),
      '@noble/hashes/sha256': path.resolve(__dirname, 'node_modules/@noble/hashes/sha2.js'),
      '@noble/hashes/sha512': path.resolve(__dirname, 'node_modules/@noble/hashes/sha2.js'),
      '@noble/hashes/hmac': path.resolve(__dirname, 'node_modules/@noble/hashes/hmac.js'),
      '@noble/hashes/ripemd160': path.resolve(__dirname, 'node_modules/@noble/hashes/legacy.js'),
      '@noble/hashes/sha1': path.resolve(__dirname, 'node_modules/@noble/hashes/legacy.js'),
      'node:crypto': browserCrypto,
      'react-dom/server': path.resolve(__dirname, 'node_modules/react-dom/server.browser.js'),
      // react-router@7 package exports prefer `.mjs` when `import` is in conditionNames;
      // webpack then hits `__webpack_modules__[id].call is not a function` on ESM interop.
      // Pin CJS builds (`$` = exact package root only, so `react-router/dom` still resolves).
      'react-router-dom$': path.resolve(__dirname, 'node_modules/react-router-dom/dist/index.js'),
      'react-router$': path.resolve(__dirname, 'node_modules/react-router/dist/production/index.js'),
      'react-router/dom$': path.resolve(__dirname, 'node_modules/react-router/dist/production/dom-export.js'),
      // @fabric/core types/message → types/federation → types/service reaches the TCP Peer
      // (service.js lazy-requires ./peer for FabricShell). The browser never builds one;
      // the NOISE WASM loader and `net` only run inside it.
      'noise-protocol-stream/noise-stream': false,
      // blessed's optional terminal widget backends (core CLI only).
      'term.js': false,
      'pty.js': false
    },
    fallback: {
      // @fabric/core/functions/fabricNativeAccel lazy-requires fs only on Node; stub in browser bundle.
      // Key.loadIdentityFromWalletFile pulls Environment, which uses os.homedir()
      // on Node. The browser never calls that path.
      "fs": false,
      "net": false,
      "os": false,
      // Program isolation uses worker_threads only on Node. The browser bundle
      // starts a blob Worker and must not pull the Node module into the graph.
      "child_process": false,
      "worker_threads": false,
      // @fabric/core types/message → … → types/service → types/peer (`dns`) and
      // the CLI (`readline`, blessed: `assert`, `zlib`), plus core services on
      // jayson (`http`, `https`, `tls`) and zeromq's cmake-ts loader (`module`).
      // All Node-only; the browser never reaches them.
      "assert": false,
      "dns": false,
      "http": false,
      "https": false,
      "module": false,
      "readline": false,
      "tls": false,
      "zlib": false,
      "crypto": browserCrypto,
      "node:crypto": browserCrypto,
      "path": require.resolve("path-browserify"),
      "buffer": require.resolve("buffer"),
      // Use stream-browserify for Node.js stream polyfill in the browser
      "stream": require.resolve("stream-browserify"),
      "process": require.resolve("process/browser")
    }
  },
  devServer: {
    // With `true`, paths containing a file extension (e.g. .css, .woff2) do not get index.html (default dot rule)
    historyApiFallback: true,
    hot: true,
    port: 3000,
    static: devServerStatic,
    // Proxy backend services when running via webpack-dev-server
    // so WebSocket / JSON-RPC and other HTTP APIs hit the real hub.
    proxy: [
      { context: ['/services'], target: hubProxyOrigin, changeOrigin: true, ws: true, on: { error: hubDevProxyOnError } },
      { context: ['/api'], target: hubProxyOrigin, changeOrigin: true, ws: true, on: { error: hubDevProxyOnError } },
      { context: ['/settings'], target: hubProxyOrigin, changeOrigin: true, on: { error: hubDevProxyOnError } }
    ],
    // Watch source directories for changes to rebuild
    watchFiles: [
      'components/**/*.js',
      'services/**/*.js',
      'reducers/**/*.js',
      'actions/**/*.js',
      'functions/**/*.js',
      'types/**/*.js',
      'settings/**/*.js'
    ],
    // Explicitly adding liveReload for better compatibility
    liveReload: true,
    // Compress output for faster loading
    compress: true,
    client: {
      overlay: { errors: true, warnings: false },
      progress: true,
      logging: 'info'
    }
  },
  // Optimization for rebuild speed during development
  watchOptions: {
    aggregateTimeout: 300,
    poll: 1000,
    ignored: /node_modules/
  },
  plugins: [
    new webpack.DefinePlugin({
      // Must match `mode` or webpack reports conflicting process.env.NODE_ENV
      'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
      'process.env.FABRIC_HUB_SEEDS': JSON.stringify(process.env.FABRIC_HUB_SEEDS || '')
    }),
    new webpack.ProvidePlugin({
      Buffer: ['buffer', 'Buffer'],
      process: 'process/browser'
    }),
    // Stub optional fabric.node (dynamic require). Matches npm package and file:../fabric-clean symlink layout.
    new webpack.NormalModuleReplacementPlugin(
      /[\\/](@fabric[\\/]core|fabric-clean)[\\/]functions[\\/]fabricNativeAccel\.js$/,
      path.resolve(__dirname, 'shims/fabricNativeAccel.browser.js')
    ),
    // ecc.js optional self-test module is missing from some @fabric/core publishes; keep browser bundle working.
    new webpack.NormalModuleReplacementPlugin(
      /[\\/]types[\\/]ecc\.selftest(\.js)?$/,
      path.resolve(__dirname, 'shims/ecc-selftest-browser.js')
    ),
    new BundleAnalyzerPlugin({
      analyzerMode: process.env.ANALYZE ? 'server' : 'disabled',
      openAnalyzer: true
    })
  ],
  // devServer handles watching; avoid watch:true with `webpack serve` (webpack-cli warning).
  watch: false
  };
};
