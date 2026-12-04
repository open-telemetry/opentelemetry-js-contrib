#!/usr/bin/env node
/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A script to replace using:
 *    lerna publish from-package --no-push --no-private --no-git-tag-version --yes
 *
 * Differences from that lerna command:
 * - Both avoid publishing "private packages", but lerna only checks `"private":
 *   "true"` in package.json and does not consider scoped packages being private
 *   by default.
 * - This directly uses `npm publish`. Lerna implements all those mechanics
 *   itself, including pre- and post- scripts, etc.
 * - Lerna does some processing of the publish output for display.
 * - Lerna has a bunch of handling for auth that I think is unnecessary here
 *   as we are using Trusted Publishing.
 * - Perhaps other things I've missed.
 *
 * This script is intended to be run in the 'release-please.yml' workflow
 * after versions have been incremented.
 */

import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';

const TOP = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const BUILD_DIR = path.join(TOP, 'build', 'npm-publish');

function getAllWorkspaceDirs() {
  const pj = JSON.parse(
    fs.readFileSync(path.join(TOP, 'package.json'), 'utf8')
  );
  return pj.workspaces
    .map(wsGlob => fs.globSync(`${wsGlob}/package.json`, { cwd: TOP }))
    .flat()
    .map(path.dirname);
}

function isPublicPackage(pj) {
  if (pj.private === true) {
    return false;
  } else if (pj.publishConfig?.access) {
    return pj.publishConfig.access === 'public';
  } else {
    // Default is *false* for scoped packages.
    return !pj.name.startsWith('@');
  }
}

function getNpmInfo(name) {
  const CACHE_TIMEOUT_MS = 60 * 60 * 1000; // 60 minutes
  const cache = ensureCacheLoaded('npmInfo');
  const cacheEntry = cache[name];
  if (cacheEntry) {
    if (cacheEntry.timestamp + CACHE_TIMEOUT_MS > Date.now()) {
      return cacheEntry.value;
    } else {
      delete cache[name];
    }
  }

  // Limited security guard on exec'ing given `name`.
  const PKG_NAME_RE = /^(@[\w_.-]+\/)?([\w_.-]+)$/;
  if (!PKG_NAME_RE.test(name)) {
    throw new Error(
      `${JSON.stringify(name)} does not look like a valid npm package name`
    );
  }

  const stdout = execSync(`npm info --json "${name}"`);
  const npmInfo = JSON.parse(stdout);

  cache[name] = {
    timestamp: Date.now(),
    value: npmInfo,
  };
  saveCache();
  return npmInfo;
}

function npmPublishUnpublishedVersions() {
  const { values: opts } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      list: { type: 'boolean' },
      'dry-run': { type: 'boolean', short: 'n' },
    },
  });
  if (opts.help) {
    console.log(`usage: node ./scripts/npm-publish.sh [opts]
options:
  -h, --help        Show this help.
  --list            Just list the packages that need publishing.
  -n, --dry-run     Use npm publish '--dry-run' option. Go through the motions
                    but do not publish.`);
    return;
  }

  let pjs = getAllWorkspaceDirs()
    .map(dir => {
      const pj = JSON.parse(
        fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
      );
      pj.dir = dir;
      pj.depNames = new Set(
        [
          Object.keys(pj.dependencies ?? {}),
          Object.keys(pj.devDependencies ?? {}),
          Object.keys(pj.peerDependencies ?? {}),
        ].flat()
      );
      return pj;
    })
    .filter(pj => isPublicPackage(pj));

  // Q: Does npm actually reject a publish of a package with a dep that doesn't
  // exist yet?  Or is this ordering so that a failure to publish one doesn't
  // mean a broken latest version of an earlier one?

  // Sort into dep order: a pkg always appears after any inter-monorepo deps
  // it has. E.g. auto-instrumentations-node will be after all instrs it
  // includes.
  // (This alg is far from optimal, but is just fine here.)
  const pjFromName = {};
  pjs.forEach(pj => {
    pjFromName[pj.name] = pj;
  });
  const unsortedNames = new Set(Object.keys(pjFromName));
  const sortedNames = [];
  while (unsortedNames.size > 0) {
    const startSize = unsortedNames.size;
    for (const name of unsortedNames) {
      const pj = pjFromName[name];
      let depFree = true; // Does pkg `name` depend on any remaining unsorted pkgs?
      for (const depName of pj.depNames) {
        if (unsortedNames.has(depName)) {
          depFree = false;
          break;
        }
      }
      if (depFree) {
        sortedNames.push(name);
        unsortedNames.delete(name);
      }
    }
    if (unsortedNames.size === startSize) {
      throw new Error(
        `unexpected noop loop: is there a circular dep in these packages? ${Array.from(unsortedNames).join(', ')}`
      );
    }
  }
  pjs = sortedNames.map(name => pjFromName[name]);

  // Determine which need to be published, if any.
  const toPublish = [];
  for (let pj of pjs) {
    const npmInfo = getNpmInfo(pj.name);
    if (!npmInfo.versions.includes(pj.version)) {
      pj.npmInfo = npmInfo;
      toPublish.push(pj);
    }
  }
  if (toPublish.length > 0) {
    console.log(
      'Packages to publish (%d of %d):',
      toPublish.length,
      pjs.length
    );
    for (let pj of toPublish) {
      console.log('  %s@%s', pj.name, pj.version);
    }
  } else {
    console.log(
      'All %d packages are published at the current version.',
      pjs.length
    );
    return;
  }

  if (opts.list) {
    return;
  }

  // Publish.
  const dryRunStr = opts['dry-run'] ? ' [dry-run]' : '';
  const npmArgs = ['publish'];
  if (opts['dry-run']) {
    npmArgs.push('--dry-run');
  }
  for (const pj of toPublish) {
    console.log(
      '\n> publish %s%s@%s (%s)\n',
      dryRunStr,
      pj.name,
      pj.version,
      pj.dir
    );

    // Notes:
    // - dist-tag: This only supports "latest". By not explicitly specifying
    //   this we get the benefit of the `npm publish` behaviour to balk if
    //   the current "latest" is newer than this version. A minor benefit.
    // - stdio: For now, redirecting through to parent process. That's handy
    //   for showing all output, no buffer limits, ANSI styles. But it means,
    //   for now, that we cannot process the output (e.g. to retry on known
    //   race conditions).
    const p = spawnSync('npm', npmArgs, {
      cwd: path.join(TOP, pj.dir),
      stdio: 'inherit',
    });
    if (p.status || p.signal) {
      throw new Error(
        `Publishing ${pj.name}@${pj.version} failed: status=${p.status}, signal=${p.signal}`
      );
    }
  }

  console.log(
    `${dryRunStr}Successfully npm published ${toPublish.length} packages.`
  );
}

// ---- caching

const gCachePath = path.join(BUILD_DIR, 'npm-publish.cache.json');
let gCache = null;

function ensureCacheLoaded(ns) {
  if (gCache === null) {
    try {
      gCache = JSON.parse(fs.readFileSync(gCachePath));
    } catch {
      gCache = {};
    }
  }
  if (!(ns in gCache)) {
    gCache[ns] = {};
  }
  return gCache[ns];
}

function saveCache() {
  if (gCache !== null) {
    fs.mkdirSync(path.dirname(gCachePath), { recursive: true });
    fs.writeFileSync(gCachePath, JSON.stringify(gCache, null, 2));
  }
}

// ---- mainline

await npmPublishUnpublishedVersions();
