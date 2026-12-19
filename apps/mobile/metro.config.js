// The sync engine and the shared types live in ../../packages and are written as ES modules with ".js" in their
// import paths. Metro has to be told where they are and how to find the ".ts" files behind those paths.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, '../../packages')];
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = resolveRequest ?? context.resolveRequest;
  if (moduleName.startsWith('.') && moduleName.endsWith('.js')) {
    try {
      return resolve(context, moduleName.slice(0, -3), platform);
    } catch {
      // fall through to the name as written
    }
  }
  return resolve(context, moduleName, platform);
};
module.exports = config;
