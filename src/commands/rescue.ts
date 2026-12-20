import { coverage } from '../core/coverage.js';
import { gitHistory } from '../core/git-source.js';
import { audit } from '../core/receipt.js';
import { files, recover } from '../core/recover.js';
import { backup, vaultHistory, vaultList, vaultDoctor, verifiedHistory, verifyVault } from '../core/vault.js';
import { display } from './text.js';

export const rescueOptions = {
  file: { type: 'string', multiple: true }, layer: { type: 'string', multiple: true },
  out: { type: 'string', multiple: true }, confirm: { type: 'string', multiple: true },
  vault: { type: 'string', multiple: true }, expect: { type: 'string', multiple: true },
  verify: { type: 'boolean', multiple: true },
  tree: { type: 'boolean', multiple: true },
} as const;

type Options = { [key in keyof typeof rescueOptions]?: key extends 'tree' | 'verify' ? boolean[] : string[] };
const usage = 'Invalid backup or recovery options. See handoff --help.';
const allowed: Record<string, string[]> = {
  coverage: ['vault'], backup: ['vault', 'confirm'], verify: ['vault', 'expect'], audit: ['out', 'expect'],
  doctor: ['vault', 'file'], list: ['vault'], history: ['vault', 'file', 'verify'], files: ['vault', 'layer', 'expect'], recover: ['file', 'layer', 'out', 'confirm', 'vault', 'expect', 'tree'],
};

export function rescueHelp(zh: boolean) {
  return `  handoff coverage [--vault <dir>]
                         ${zh ? '检查已保存的检查点和未跟踪文件数' : 'Review saved checkpoints and count untracked files'}
  handoff backup <id> --vault <dir>
                         ${zh ? '将两层备份到仓库外，重复内容只存一次' : 'Back up both layers outside Git; reuse identical data'}
  handoff doctor --vault <dir> [--file <path>]
                         ${zh ? '脱离 Git 检查全部备份及指定路径' : 'Check all backups offline, optionally tracing one path'}
  handoff list --vault <dir>
  handoff verify <id> --vault <dir> [--expect <sha256>]
                         ${zh ? '列出或校验离线备份' : 'List or verify offline backups'}
  handoff history --file <path> [--vault <dir> [--verify]]
                         ${zh ? '按路径查找；--verify 只校验该路径的离线内容' : 'Find versions; --verify checks just this path offline'}
  handoff files <id> --layer working|staged [--vault <dir> [--expect <sha256>]]
  handoff recover <id> --layer working|staged (--file <path> | --tree)
                  --out <new-path> [--vault <dir> [--expect <sha256>]]
                         ${zh ? '查看文件或另存到新位置，附校验回执' : 'Inspect files or export a new copy with a receipt'}
  handoff audit --out <path> [--expect <receipt-sha256>]
                         ${zh ? '通过回执检查已导出的副本' : 'Check an export against its receipt'}
  ${zh ? '--expect：verify、files 和 recover 用备份清单摘要；audit 用回执摘要。' :
    '--expect: manifest digest for verify, files and recover; receipt digest for audit.'}
  ${zh ? '备份和另存先预览；原命令加 --confirm TOKEN 确认。--vault 和 --out 用绝对路径。' :
    'Backup and recover preview first; repeat with --confirm TOKEN. Use absolute --vault and --out paths.'}`;
}

export function runRescue(command: string, id: string | undefined, opts: Options, zh: boolean, json: boolean) {
  const supplied = Object.keys(rescueOptions).filter(k => opts[k as keyof Options] !== undefined);
  if (!Object.hasOwn(allowed, command) || ((command === 'list' || command === 'doctor') && !supplied.length)) {
    if (supplied.length) throw new Error(usage);
    return false;
  }
  for (const key of supplied) {
    const values = opts[key as keyof Options]!;
    if (!allowed[command].includes(key) || values.length !== 1 || !values[0]) throw new Error(usage);
  }
  const layer = opts.layer?.[0], file = opts.file?.[0], out = opts.out?.[0], confirm = opts.confirm?.[0];
  const vault = opts.vault?.[0], expect = opts.expect?.[0]?.toLowerCase();
  if (expect && !/^[a-f0-9]{64}$/.test(expect)) throw new Error('Expected a 64-digit hexadecimal SHA-256.');
  const cwd = process.cwd();
  const print = (value: unknown) => console.log(JSON.stringify(value));
  const preview = (token: string) => console.log((zh ? '仅预览。核对后在原命令末尾加上：' :
    'Preview only. Check the details, then repeat with: ') + '--confirm ' + token);
  if (command === 'coverage') {
    if (id !== undefined) throw new Error(usage);
    const report = coverage(cwd, vault);
    if (report.points.some(p => p.status === 'failed')) process.exitCode = 2;
    else if (!report.points.length || report.untracked || report.points.some(p => p.status === 'missing')) process.exitCode = 1;
    if (json) print(report);
    else {
      const labels = zh ? { unchecked: '未检查备份', missing: '缺少备份', verified: '两层已校验', failed: '校验失败' }
        : { unchecked: 'Backup not checked', missing: 'Backup missing', verified: 'Both layers verified', failed: 'Verification failed' };
      console.log(zh ? '仅检查已保存的检查点，不含之后的改动。' : 'Saved checkpoints only; later edits are not covered.');
      if (!report.points.length) console.log(zh ? '尚无检查点。' : 'No checkpoints yet.');
      for (const p of report.points) console.log(p.shortId, labels[p.status]);
      console.log(zh ? '当前未跟踪文件（不含忽略项）：' : 'Current untracked files (excluding ignored):', report.untracked);
    }
  } else if (command === 'doctor') {
    if (id !== undefined || !vault) throw new Error(usage);
    const report = vaultDoctor(vault, file);
    if (!report.ok) process.exitCode = 2;
    if (json) print(report);
    else {
      console.log(zh ? '离线校验：' : 'Offline check:', report.ok ? (zh ? '通过' : 'OK') : (zh ? '未通过' : 'NOT OK'));
      if (!report.points.length) console.log(zh ? '没有备份清单。' : 'No backup manifests found.');
      for (const p of report.points) {
        if (!p.readable) {
          console.log(p.shortId, zh ? '清单不可读，无法判断' : 'Unreadable manifest; status unknown');
          continue;
        }
        const layer = (s: typeof p.working) => {
          const label = !s.file ? '' : !zh ? s.file :
            s.file === 'verified' ? '该文件通过' : s.file === 'failed' ? '该文件未通过' : '无此文件';
          return s.verified + '/' + s.total + (label ? ' (' + label + ')' : '');
        };
        console.log(p.shortId, p.createdAt, zh ? '工作区已校验' : 'Working verified', layer(p.working),
          zh ? '暂存区已校验' : 'Staged verified', layer(p.staged));
      }
      console.log(zh ? '未通过的对象 / 已引用对象：' : 'Failed / referenced objects:', report.failedObjects, '/', report.objects);
      if (report.unknown || report.unreferenced) console.log(zh ? '未知条目 / 未找到引用的对象：' :
        'Unknown entries / objects without known references:', report.unknown, '/', report.unreferenced);
      if (report.ok) console.log(zh ? '两层累计字节 / 库文件字节：' : 'Logical layer bytes / vault file bytes:',
        report.logicalBytes, '/', report.storedBytes);
    }
  } else if (command === 'audit') {
    if (id !== undefined || !out) throw new Error(usage);
    const result = audit(out, expect);
    if (json) print(result);
    else console.log(zh ? '副本与回执一致' : 'Export matches receipt', result.id, result.layer, 'SHA-256:', result.sha256);
  } else if (command === 'list') {
    if (id !== undefined || !vault) throw new Error(usage);
    const points = vaultList(vault);
    if (points.some(p => !p.readable)) process.exitCode = 2;
    if (json) print(points);
    else {
      if (!points.length) console.log(zh ? '尚无完整的备份清单。' : 'No backup manifests found.');
      for (const point of points) {
        if (point.readable) console.log(point.shortId, point.createdAt, point.head.slice(0, 8),
          zh ? '工作区 / 暂存区:' : 'Working / staged:', point.workingFiles, '/', point.stagedFiles);
        else console.log(point.shortId, zh ? '清单损坏或不可读' : 'Unreadable manifest');
      }
      if (points.length) console.log(zh ? '列表不校验文件内容。请用 handoff verify。' :
        'Listing does not verify file contents. Use handoff verify.');
    }
  } else if (command === 'history') {
    if (id !== undefined || !file) throw new Error(usage);
    if (opts.verify) {
      if (!vault) throw new Error(usage);
      const versions = verifiedHistory(vault, file);
      if (versions.some(p => !p.readable || p.working === 'failed' || p.staged === 'failed')) process.exitCode = 2;
      if (json) print(versions);
      else {
        const label = (status: string) => !zh ? status :
          status === 'verified' ? '校验通过' : status === 'absent' ? '无此路径' : '校验失败';
        if (!versions.length) console.log(zh ? '没有备份清单。' : 'No backup manifests found.');
        for (const p of versions) {
          if (!p.readable) console.log(p.shortId, zh ? '清单不可读，状态未知' : 'Unreadable manifest; status unknown');
          else console.log(p.shortId, p.createdAt, zh ? '工作区:' : 'Working:', label(p.working),
            zh ? '暂存区:' : 'Staged:', label(p.staged));
        }
      }
      return true;
    }
    const points = vault ? vaultHistory(vault, file) : gitHistory(cwd, file);
    if (points.some(p => !p.readable)) process.exitCode = 2;
    if (json) print(points);
    else {
      if (!points.length) console.log(zh ? '没有保存过该路径的普通文件。' : 'No saved regular file at this path.');
      for (const point of points) {
        if (!point.readable) console.log(point.shortId, zh ? '清单不可读，历史记录不完整。' : 'Unreadable manifest; history is incomplete.');
        else console.log(point.shortId, point.createdAt, zh ? '工作区:' : 'working:', point.working?.blobOid.slice(0, 12) ?? '-',
          zh ? '暂存区:' : 'staged:', point.staged?.blobOid.slice(0, 12) ?? '-');
      }
    }
  } else if (command === 'backup') {
    if (!id || !vault) throw new Error(usage);
    const result = backup(cwd, id, vault, confirm);
    if (json) print(result);
    else {
      console.log(result.id, result.createdAt, '→', display(result.vault));
      console.log(zh ? '工作区 / 暂存区:' : 'Working / staged:', result.workingFiles, '/', result.stagedFiles,
        zh ? '去重后字节数:' : 'Unique bytes:', result.uniqueBytes);
      if (result.dryRun) {
        console.log(zh ? '仅已跟踪的普通文件。备份未加密。' : 'Regular tracked files only. Backups are not encrypted.');
        preview(result.token);
      } else {
        console.log(zh ? '已校验。新增 / 复用对象:' : 'Verified. New / reused objects:', result.storedObjects, '/', result.reusedObjects);
        console.log(zh ? '请另存清单 SHA-256:' : 'Keep this manifest SHA-256 separately:', result.sha256);
      }
    }
  } else if (command === 'verify') {
    if (!id || !vault) throw new Error(usage);
    const result = verifyVault(vault, id, expect);
    if (json) print(result);
    else console.log(zh ? '备份内容校验通过' : 'Backup verified', result.id, 'SHA-256:', result.sha256);
  } else {
    if (!id || (layer !== 'working' && layer !== 'staged') || (expect && !vault)) throw new Error(usage);
    if (command === 'files') {
      const result = files(cwd, id, { layer, vault, expect });
      if (json) print(result);
      else {
        console.log(result.id, result.createdAt, result.layer, result.files.length);
        for (const entry of result.files) console.log(entry.bytes, display(entry.path));
      }
    } else {
      if (!out || !!file === !!opts.tree) throw new Error(usage);
      const copy = recover(cwd, id, { file, layer, vault, expect }, out, confirm);
      if (json) print(copy);
      else {
        console.log(copy.id, copy.createdAt);
        console.log([copy.file ? display(copy.file) : '--tree', copy.layer, '→', display(copy.out), copy.files,
          zh ? '个文件' : 'file(s)', copy.bytes, zh ? '字节' : 'bytes'].join(' '));
        console.log(zh ? '校验回执:' : 'Receipt:', display(copy.receipt));
        if (copy.dryRun) preview(copy.token);
        else {
          console.log(zh ? '已核对副本，未覆盖原文件。' : 'Copy verified. Original left untouched.');
          console.log('SHA-256:', copy.sha256);
          console.log(zh ? '回执 SHA-256:' : 'Receipt SHA-256:', copy.receiptSha256);
        }
      }
    }
  }
  return true;
}
