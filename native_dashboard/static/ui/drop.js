// DataTransfer becomes protected as soon as the drop handler yields. A
// webkit entry's fullPath is relative to a virtual root, never the OS path.
export function droppedPath(transfer) {
  const files = Array.from(transfer.files || []);
  if (files.length > 1) return "";
  const lines = type => (transfer.getData?.(type) || "").split(/\r?\n/)
    .map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  const uris = lines("text/uri-list");
  if (uris.length > 1) return "";
  const text = lines("text/plain");
  for (const raw of [files[0]?.path, uris[0], text.length === 1 && text[0]]) {
    if (!raw) continue;
    const value = raw.replace(/^(['"])(.*)\1$/, "$2");
    if (/[\\/]fakepath[\\/]/i.test(value) || /^file:\/\/\/\.file\/id=/i.test(value)) continue;
    if (/^(?:file:\/\/|\/|[a-z]:[\\/]|\\\\|~\/)/i.test(value)) return value;
  }
  return "";
}

export function acceptsDropFile(path, includeConfig = true) {
  const name = path.split(/[\\/]/).pop();
  if (name.startsWith("._")) return false;
  if (/\.json$/i.test(name)) return includeConfig;
  if (!/\.csv(?:\.gz)?$/i.test(name)) return false;
  return !/(?:^|[^a-z0-9])(?:(?:loco|locust|swarm|simulated)[ _-]*)?agents?(?=$|[^a-z]|data|log|positions?|trajector)|simulateddata|banddata|\(clone\)|leaderlocust|leadercylinder|optomotordrum|grating[ _]generator|^dl220thp_thermo/i.test(name)
    && !(/_thermo/i.test(name) && !/vr/i.test(name));
}

async function readDroppedEntry(entry, prefix, items) {
  if (entry.isFile) {
    if (acceptsDropFile(entry.name, false)) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      items.push({path: `${prefix}${entry.name}`, size: file.size, file});
    }
    return;
  }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  while (true) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const child of batch) await readDroppedEntry(child, `${prefix}${entry.name}/`, items);
  }
}

export async function collectDroppedItems(transfer) {
  const items = [];
  const entries = [...(transfer.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) {
    for (const entry of entries) await readDroppedEntry(entry, "", items);
  } else {
    return collectPickedFiles(transfer.files, false);
  }
  return items;
}

export function collectPickedFiles(fileList, includeConfig = true) {
  const items = [];
  for (const file of fileList || []) {
    const path = (file.webkitRelativePath || file.name || "").replace(/\\/g, "/");
    if (acceptsDropFile(path, includeConfig)) items.push({path, size: file.size, file});
  }
  return items;
}
