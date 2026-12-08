// Stamps the iOS and Android projects with the app version (package.json) and a build number that goes up on every commit.
// Run before every native build:  npm run build:native
//   version  = package.json "version"  (bump it by hand for a release: 1.1.0 -> 1.2.0)
//   build    = number of commits on this branch (or $APP_BUILD), so every build is distinguishable and store updates always increase
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
let build = process.env.APP_BUILD;
if (!build) { try { build = execSync('git rev-list --count HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* no git */ } }
if (!/^\d+$/.test(build || '')) { console.error('Could not work out a build number. Set APP_BUILD=<integer>.'); process.exit(1); }

const edit = (file, pairs) => {
  let s = readFileSync(file, 'utf8');
  for (const [re, to] of pairs) { if (!re.test(s)) throw new Error(`${file}: pattern ${re} not found`); s = s.replace(re, to); }
  writeFileSync(file, s);
};
edit('ios/App/App.xcodeproj/project.pbxproj', [[/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`], [/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`]]);
edit('android/app/build.gradle', [[/versionCode \d+/, `versionCode ${build}`], [/versionName "[^"]*"/, `versionName "${version}"`]]);
console.log(`Native projects stamped: version ${version}, build ${build}`);
