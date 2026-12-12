import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { Bridge, containedFile, relativeParts } from './bridge';

type Project = {id: string; name: string; ledger_id: string; sources: {id: string; repository_id: string}[]};
type FileEntry = {path: string; source_id: string; repo_path: string; total: number; human: number; agent: number; deferred: number};
type State = {project: Project; digest: string; service: string; baseline: {id: number; revision: number}; files: FileEntry[]};
type Root = {source_id: string; repository_id: string; commit_id: string; review_ref: string; path: string};
function isString(x: unknown): x is string { return typeof x === 'string' && x.length > 0; }
function trusted(): void { if (!vscode.workspace.isTrusted) throw Error('Trust this workspace before using Know Your Code.'); }
let hostAuthority = '';
function uriForHostPath(p: string): vscode.Uri {
  return hostAuthority ? vscode.Uri.from({scheme: 'vscode-remote', authority: hostAuthority, path: p.replace(/\\/g, '/')}) : vscode.Uri.file(p);
}
function identity(value: any, s: State) {
  if (value?.project_id !== s.project.id || value?.ledger_id !== s.project.ledger_id || value?.config_digest !== s.digest) throw Error('Project identity or configuration changed. Refresh and try again.');
}
class Review implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.TextDocumentContentProvider, vscode.Disposable {
  private changed = new vscode.EventEmitter<void>(); readonly onDidChangeTreeData = this.changed.event;
  private docs = new Map<string, string>(); private issued = new WeakSet<object>(); private bridge?: Bridge; private epoch = 0; private controller = new AbortController(); private state?: State; private disposed = false;
  private view?: vscode.TreeView<vscode.TreeItem>;
  constructor(private context: vscode.ExtensionContext) {}
  setView(view: vscode.TreeView<vscode.TreeItem>) { this.view = view; }
  configurationChanged() { this.invalidate(); this.state = undefined; if (this.view) { this.view.description = ''; this.view.message = 'Select a project'; } this.changed.fire(); }
  dispose() { this.disposed = true; this.invalidate(); this.changed.dispose(); this.docs.clear(); }
  private invalidate() { this.epoch++; this.controller.abort(); this.controller = new AbortController(); this.bridge?.dispose(); this.bridge = undefined; }
  private connection(): Bridge {
    trusted();
    if (!this.bridge) {
      const config = vscode.workspace.getConfiguration('knowYourCode');
      this.bridge = new Bridge(config.get<string>('companionPath', ''), config.get<string>('configPath', ''));
    }
    return this.bridge;
  }
  private async call(args: string[], body: object = {}) { return this.connection().call(args, body, this.controller.signal); }
  private current(epoch: number) { if (this.disposed || epoch !== this.epoch) throw Error('Request cancelled'); }
  private async catalog() {
    const c = await this.call(['projects']);
    if (c?.protocol !== 2 || !isString(c.service_id) || !isString(c.config_digest) || !Array.isArray(c.projects)) throw Error('Incompatible companion catalog. Select an E01-compatible installation.');
    for (const p of c.projects) if (!isString(p.id) || !isString(p.name) || !isString(p.ledger_id) || p.config_digest !== c.config_digest || !Array.isArray(p.sources) || p.sources.some((s: any) => !isString(s.id) || !isString(s.repository_id))) throw Error('Invalid companion project catalog.');
    return c;
  }
  async select(projectId?: unknown) {
    trusted(); this.invalidate(); this.state = undefined; this.changed.fire(); const epoch = this.epoch;
    const catalog = await this.catalog(); this.current(epoch);
    if (projectId !== undefined && typeof projectId !== 'string') throw Error('Invalid project selection.');
    const choices = catalog.projects.map((p: Project) => ({label: p.name, description: p.id, detail: `Ledger ${p.ledger_id}`, project: p}));
    const picked = projectId === undefined ? await vscode.window.showQuickPick(choices, {placeHolder: 'Select a configured review project'}) : choices.find((x: any) => x.project.id === projectId);
    if (projectId !== undefined && !picked) throw Error('Project is not in the validated catalog.');
    this.current(epoch); if (!picked) return;
    const p: Project = (picked as any).project;
    return this.load(p, catalog, epoch);
  }
  private async load(project: Project, catalog: any, epoch: number) {
    const result = await this.call(['status', '--project', project.id]); this.current(epoch);
    const state: State = {project, digest: catalog.config_digest, service: catalog.service_id, baseline: result.baseline, files: result.files};
    identity(result, state);
    if (result.needs_recovery || result.upgrade_required) throw Error('The project requires recovery or an explicit engine upgrade. Resolve it outside the extension.');
    if (!result.baseline || !Number.isSafeInteger(result.baseline.id) || !Number.isSafeInteger(result.baseline.revision)) throw Error('This project has no current baseline. Create one using the existing companion workflow.');
    if (!Array.isArray(result.files) || result.files.some((f: any) => !isString(f.path) || !isString(f.source_id) || !isString(f.repo_path))) throw Error('Invalid status file list.');
    this.state = state; if (this.view) { this.view.description = `${project.name} · baseline ${state.baseline.id}`; this.view.message = `${state.files.length} files · revision ${state.baseline.revision}`; } this.changed.fire();
    return {project_id: project.id, baseline: state.baseline.id, revision: state.baseline.revision, files: state.files.map(f => f.path)};
  }
  async refresh() {
    trusted(); const old = this.state; this.invalidate(); this.state = undefined; this.changed.fire();
    if (!old) { await this.select(); return; }
    const epoch = this.epoch, catalog = await this.catalog(); this.current(epoch);
    const p = catalog.projects.find((x: Project) => x.id === old.project.id && x.ledger_id === old.project.ledger_id);
    if (!p || catalog.service_id !== old.service) throw Error('The selected project or installation changed. Select a project again.');
    await this.load(p, catalog, epoch);
  }
  getTreeItem(item: vscode.TreeItem) { return item; }
  getChildren(): vscode.TreeItem[] {
    if (!vscode.workspace.isTrusted || !this.state) return [];
    return this.state.files.map(f => {
      const item = new vscode.TreeItem(`${f.source_id}/${f.repo_path}`, vscode.TreeItemCollapsibleState.None);
      item.description = `${(f.human || 0) + (f.agent || 0)}/${f.total || 0}`;
      item.tooltip = `${f.path} · baseline ${this.state!.baseline.id} · reviewed ${item.description}`;
      item.iconPath = vscode.ThemeIcon.File; this.issued.add(item);
      item.command = {command: 'knowYourCode.openFile', title: 'Open Baseline File', arguments: [item]};
      (item as any).entry = f; return item;
    });
  }
  private async roots(s: State, epoch: number): Promise<Root[]> {
    const result = await this.call(['request', '--project', s.project.id, '--action', 'review_roots'], {project_id: s.project.id, ledger_id: s.project.ledger_id, config_digest: s.digest, baseline: s.baseline.id, revision: s.baseline.revision});
    this.current(epoch); identity(result, s);
    if (result.baseline !== s.baseline.id || result.revision !== s.baseline.revision || !Array.isArray(result.roots) || result.roots.length !== s.project.sources.length) throw Error('Review roots are stale or incomplete. Refresh and try again.');
    const ids = new Set<string>();
    for (const root of result.roots) {
      const source = s.project.sources.find(x => x.id === root.source_id);
      if (!source || source.repository_id !== root.repository_id || ids.has(root.source_id) || !isString(root.path) || !path.isAbsolute(root.path) || !isString(root.commit_id) || !isString(root.review_ref)) throw Error('Invalid review roots from companion.');
      ids.add(root.source_id);
    }
    return result.roots;
  }
  async open(item: unknown) {
    trusted(); if (!this.state) throw Error('Select a baseline file from the review tree.');
    const s = this.state, epoch = this.epoch;
    const f: FileEntry | undefined = typeof item === 'string' ? s.files.find(x => x.path === item) : item && typeof item === 'object' && this.issued.has(item) ? (item as any).entry : undefined;
    if (!f) throw Error('Select a baseline file from the review tree.');
    if (!s.files.includes(f)) throw Error('File selection is stale. Refresh the review tree.');
    relativeParts(f.repo_path);
    const roots = await this.roots(s, epoch), root = roots.find(x => x.source_id === f.source_id);
    if (!root) throw Error('No verified review root for this file.');
    const data = await this.call(['request', '--project', s.project.id, '--action', 'file'], {project_id: s.project.id, ledger_id: s.project.ledger_id, config_digest: s.digest, baseline: s.baseline.id, path: f.path});
    this.current(epoch);
    if (data?.source_id !== root.source_id || data.repository_id !== root.repository_id || data.repo_path !== f.repo_path || data.commit_id !== root.commit_id || !isString(data.blob_id) || typeof data.content !== 'string') throw Error('Baseline file identity differs from the verified review root. Refresh and try again.');
    const rechecked = await this.roots(s, epoch);
    const currentRoot = rechecked.find(x => x.source_id === root.source_id);
    if (!currentRoot || currentRoot.path !== root.path || currentRoot.commit_id !== root.commit_id || currentRoot.review_ref !== root.review_ref) throw Error('Review root changed. Refresh and try again.');
    let opened = false;
    try {
      const filename = await containedFile(root.path, f.repo_path); this.current(epoch);
      const disk = await fs.readFile(filename, 'utf8'); this.current(epoch);
      const uri = uriForHostPath(filename), existing = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
      if (disk === data.content && (!existing || (!existing.isDirty && existing.getText() === data.content))) {
        const doc = await vscode.workspace.openTextDocument(uri); this.current(epoch);
        if (!doc.isDirty && doc.getText() === data.content && await fs.readFile(filename, 'utf8') === data.content) { await vscode.window.showTextDocument(doc); opened = true; }
      }
    } catch { /* Display the authoritative blob when the worktree is unavailable or different. */ }
    this.current(epoch);
    if (!opened) {
      const uri = vscode.Uri.from({scheme: 'know-your-code-baseline', path: `/${encodeURIComponent(s.project.id)}/baseline-${s.baseline.id}/${encodeURIComponent(f.source_id)}/${f.repo_path.split('/').map(encodeURIComponent).join('/')}`, query: `blob=${encodeURIComponent(data.blob_id)}`});
      this.docs.set(uri.toString(), data.content);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
      void vscode.window.showInformationMessage('Showing the read-only baseline: the review worktree file is missing, changed, or has unsaved edits.');
    }
    return vscode.window.activeTextEditor?.document.uri;
  }
  provideTextDocumentContent(uri: vscode.Uri): string { return this.docs.get(uri.toString()) ?? 'Baseline content is no longer available. Open it again from the review tree.'; }
  async workspace() {
    trusted(); const s = this.state; if (!s) throw Error('Select a review project first.');
    const epoch = this.epoch, roots = await this.roots(s, epoch); this.current(epoch);
    if (!roots.length) throw Error('This project has no review roots.');
    await vscode.workspace.fs.createDirectory(this.context.globalStorageUri); this.current(epoch);
    const filename = `review-${Date.now()}-${Math.random().toString(36).slice(2)}.code-workspace`;
    const target = vscode.Uri.joinPath(this.context.globalStorageUri, filename);
    const folders = roots.map(r => ({name: `${s.project.name} · baseline ${s.baseline.id} · ${r.source_id} (${r.repository_id})`, uri: uriForHostPath(r.path).toString()}));
    await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify({folders}, null, 2), 'utf8')); this.current(epoch);
    await vscode.commands.executeCommand('vscode.openFolder', target, {forceNewWindow: true});
  }
  help() { trusted(); void vscode.window.showInformationMessage('Set absolute companion and TOML paths in user or remote machine settings. The companion must support E01 review_roots. Select a project, then refresh or open its review workspace. The extension never starts the web service.'); }
}
export function activate(context: vscode.ExtensionContext) {
  hostAuthority = context.extensionUri.scheme === 'vscode-remote' ? context.extensionUri.authority : '';
  const review = new Review(context); const view = vscode.window.createTreeView('knowYourCode.review', {treeDataProvider: review}); review.setView(view);
  const command = (name: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(name, async (...args) => { try { trusted(); return await fn(...args); } catch (e) { if ((e as Error).message !== 'Request cancelled') void vscode.window.showErrorMessage(`Know Your Code: ${(e as Error).message}`); } });
  context.subscriptions.push(review, view, vscode.workspace.registerTextDocumentContentProvider('know-your-code-baseline', review),
    command('knowYourCode.selectProject', id => review.select(id)), command('knowYourCode.refresh', () => review.refresh()), command('knowYourCode.openReviewWorkspace', () => review.workspace()), command('knowYourCode.openFile', item => review.open(item)), command('knowYourCode.help', () => review.help()),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('knowYourCode')) review.configurationChanged(); }));
}
export function deactivate() {}
