import { fileURLToPath } from "node:url";
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, stat, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { reviewLink } from './public/handoff.js';
import { extensions } from './assets.mjs';

const exec = promisify(execFile);

// Use Launch Services so the handoff opens in the user's signed-in Dia profile.
// Do not inspect an authenticated page, simulate a submit click or store cookies.
export async function openDia(href) {
  const app = (process.env.DIA_PATH || '/Applications/Dia.app').replace(/\.app\/Contents\/MacOS\/[^/]+$/, '.app');
  try {
    await exec('/usr/bin/open', ['-a', app, href], { timeout: 12000 });
  } catch {
    throw new Error('Could not open Dia. Check DIA_PATH or use the direct link and copy controls.');
  }
}

export async function checkDia(network, directory, launch = openDia) {
  try {
    await launch(reviewLink({ network }));
    return { status: 'review', message: network === 'instagram'
      ? 'Opened Instagram in Dia. Check the active profile before sharing.'
      : 'Opened Dia. Check the account in that tab and sign in if prompted.' };
  } catch (error) {
    return { status: 'error', message: error.message };
  }
}

export async function prepareDia(target, asset, launch = openDia) {
  const href = reviewLink(target, !!asset);
  await launch(href);
  const hint = target.network === 'tiktok' ? 'Upload your file and paste the caption.'
    : target.network === 'instagram' ? 'Choose Create → Post, add your file, paste the caption and review before sharing.'
    : target.network === 'reddit' ? 'Verify the community, title, media and flair.'
    : asset ? 'Attach the file and check the text.' : 'Check the text and account.';
  return 'Review in Dia. ' + hint + ' If prompted, sign in and reopen. Mark published after posting.';
}

function exportPath(directory, postId, network, asset) {
  if (!/^[a-f0-9-]{36}$/i.test(postId) || !['x','reddit','tiktok','instagram'].includes(network) ||
      !Object.hasOwn(extensions, asset.type)) throw new Error('Invalid handoff.');
  return resolve(directory, 'handoffs', network + '-' + postId + '.' + extensions[asset.type]);
}
export async function revealMedia(directory, postId, network, asset, reveal = path => exec('/usr/bin/open', ['-R', path], { timeout: 12000 })) {
  if (!asset) throw new Error('This post has no media.');
  const path = exportPath(directory, postId, network, asset);
  try {
    await mkdir(resolve(directory, 'handoffs'), { recursive:true, mode:0o700 });
    const info = await stat(path).catch(() => null);
    if (!info) await copyFile(asset.path, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    await reveal(path);
  } catch {
    throw new Error('Could not reveal the file. Download the media instead.');
  }
}

export async function clearHandoff(directory, postId, network, asset) {
  if (asset) await unlink(exportPath(directory, postId, network, asset)).catch(() => {});
}

// Bring an already open rules tab forward when the dashboard itself is in Dia.
// Only return to the original local dashboard if the user stayed on the rules tab.
const focusRules = `on run argv
  set AppleScript's text item delimiters to "?"
  set subName to item 1 of argv
  set rootURL to "https://www.reddit.com/"
  set urls to {rootURL & "mod/" & subName & "/rules/", rootURL & "r/" & subName & "/about/rules/"}
  tell application "Dia"
    set original to active tab of front window
    if (first text item of (get URL of original)) is in urls then return ""
    if URL of original does not start with (item 2 of argv) then error "Select rules"
    set priorId to id of original
    repeat with t in tabs of front window
      if (first text item of (get URL of t)) is in urls then
        focus t
        return priorId
      end if
    end repeat
    error "Open rules"
  end tell
end run`;
const restoreDashboard = `on run argv
  tell application "Dia"
    if URL of active tab of front window starts with ("https://www.reddit.com/mod/" & (item 1 of argv) & "/rules/") then
      repeat with t in tabs of front window
        if id of t is (item 2 of argv) and URL of t starts with (item 3 of argv) then
          focus t
          return
        end if
      end repeat
    end if
  end tell
end run`;

let importing = false;
export async function copyDiaRules(name, origin) {
  if (importing || !/^[a-z0-9_]{2,21}$/.test(name)) throw Error();
  importing = true;
  const dashboard = origin + '/';
  let prior;
  try {
    prior = (await exec('/usr/bin/osascript', ['-e',focusRules,name,dashboard], {timeout:5000})).stdout.trim();
    const script = fileURLToPath(new URL('./dia-rules.swift',import.meta.url));
    return (await exec('/usr/bin/swift',[script,name],{timeout:15000,maxBuffer:100000})).stdout.trim();
  } finally {
    if (prior) await exec('/usr/bin/osascript',['-e',restoreDashboard,name,prior,dashboard],{timeout:5000}).catch(()=>{});
    importing = false;
  }
}
