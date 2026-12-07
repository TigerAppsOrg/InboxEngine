import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Test-label discovery only. This convention must never influence production selection. */
export async function discoverSampleGroups(directory: string) {
  const files = (await readdir(directory)).sort();
  const groups = new Map<string, { name: string; files: { file: string; expectedUseful: boolean }[] }>();
  for (const file of files) {
    const match = /^(.*?)(?:-(\d+))?\.(?:png|jpe?g|pdf)$/i.exec(file);
    if (!match) continue;
    const name = match[1];
    const group = groups.get(name) ?? { name, files: [] };
    group.files.push({ file, expectedUseful: !match[2] }); groups.set(name, group);
  }
  return Promise.all([...groups.values()].map(async group => {
    const notes = await readFile(join(directory, `${group.name}.txt`), 'utf8');
    const subject = /^Subject:\s*(.+)$/m.exec(notes)?.[1];
    const date = /^Sent:\s*(\d{4}-\d\d-\d\d) (\d\d:\d\d) (EST|EDT)\s*$/m.exec(notes);
    if (!subject || !date) throw new Error(`Missing Subject/Sent context for sample group ${group.name}`);
    const sentAt = new Date(`${date[1]}T${date[2]}:00${date[3] === 'EST' ? '-05:00' : '-04:00'}`);
    if (!Number.isFinite(sentAt.getTime())) throw new Error(`Invalid sample send timestamp: ${group.name}`);
    const sender = /^Sender:\s*(.*?)\s*<([^>]+)>/m.exec(notes);
    return { ...group, subject, sentAt, senderName: sender?.[1], senderEmail: sender?.[2],
      body: notes.replace(/^(?:Subject|Sender|Sent):[^\n]*\n?/gm, '').trim() };
  }));
}
