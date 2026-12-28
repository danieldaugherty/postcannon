import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const project = 'accelery-ai';
export const bucket = 'accelery-ai-postcannon-staging';
const region = 'us';
const signer = 'postcannon-staging@accelery-ai.iam.gserviceaccount.com';

function objectUrl(id) {
  if (!/^[a-f0-9-]{36}\.(jpg|mp4)$/.test(id)) throw new Error('Invalid staging object.');
  return `gs://${bucket}/instagram/${id}`;
}

async function storage(args) {
  try {
    return (await exec('gcloud', ['storage', ...args, `--project=${project}`,
      `--impersonate-service-account=${signer}`, '--quiet'], { timeout: 120_000 })).stdout;
  } catch (error) {
    const detail = String(error.stderr ?? '');
    if (/No URLs matched|No such object|matched no objects/i.test(detail)) throw Object.assign(new Error('Staging object absent.'), { absent: true });
    throw new Error('Accelery storage request failed. Check gcloud sign-in and staging permissions.');
  }
}

export async function stageMedia(id, asset) {
  const object = objectUrl(id);
  await storage(['cp', '--content-type=' + asset.type, '--cache-control=private,no-store', asset.path, object]);
  const signed = JSON.parse(await storage([
    'sign-url', object, `--region=${region}`, '--path-style-url', '--duration=30m', '--format=json',
  ]));
  const url = new URL(signed[0].signed_url);
  if (url.origin !== 'https://storage.googleapis.com') throw new Error('Unexpected Accelery media URL.');
  return url.href;
}

export async function removeStagedMedia(id) {
  try {
    await storage(['rm', objectUrl(id)]);
  } catch (error) {
    if (!error.absent) throw error;
  }
}
