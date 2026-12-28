// Run from the pre-update composer tab to save its existing form and file.
export async function recoverDraft() {
  const form = document.querySelector('#composer');
  if (!form) throw new Error('Open the original PostCannon composer tab.');
  const fields = [...new FormData(form)].filter(([, value]) => typeof value === 'string');
  const file = document.querySelector('#file')?.files[0];
  let assetId;
  if (file) {
    const upload = await fetch('/api/media', {
      method: 'POST', headers: { 'Content-Type': file.type }, body: file,
    });
    const result = await upload.json();
    if (!upload.ok) throw new Error(result.error);
    assetId = result.id;
  }
  const response = await fetch('/api/drafts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields, assetId }),
  });
  if (!response.ok) throw new Error((await response.json()).error);
  document.querySelector('#notice').textContent = 'Draft saved. Open PostCannon in a new tab to resume.';
  return 'Draft saved. Open PostCannon in a new tab to resume.';
}
