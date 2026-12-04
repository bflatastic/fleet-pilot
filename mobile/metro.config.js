// The app shares the engine's types and pure logic (../src/shared) instead of copying them.
const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, '../src/shared')]
// Helpers Babel adds to the shared files resolve from this app, not the desktop app's node_modules.
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
module.exports = config
