import { resolve } from 'node:path';

export const LOCAL_CHECK_EXCLUDES = ['sidecar/regression/**'];

export function isLocalCheck() {
  return process.env.CI !== 'true';
}

export function gitExcludePathspecs() {
  return LOCAL_CHECK_EXCLUDES.map((pattern) => `:!${pattern}`);
}

export function pathsRelativeTo(directory) {
  const prefix = `${directory.replace(/\/$/, '')}/`;
  return LOCAL_CHECK_EXCLUDES.filter((pattern) => pattern.startsWith(prefix)).map((pattern) =>
    pattern.slice(prefix.length),
  );
}

export function localTypecheckConfig(config, projectRoot) {
  const excludedRoots = pathsRelativeTo('sidecar').map((pattern) => pattern.split('/')[0]);
  const include = config.include
    .filter(
      (pattern) =>
        !excludedRoots.some(
          (excluded) => pattern === excluded || pattern.startsWith(`${excluded}/`),
        ),
    )
    .map((pattern) => resolve(projectRoot, pattern));
  return {
    include,
    exclude: excludedRoots.map((path) => resolve(projectRoot, path)),
  };
}
