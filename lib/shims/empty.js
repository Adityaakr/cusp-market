// Browser stand-in for Node built-ins that libraries reference on server-only paths
// (Anchor's browser build mentions `fs` for ANCHOR_WALLET, which the app never uses).
module.exports = {};
